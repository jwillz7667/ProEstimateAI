import Foundation

/// Protocol defining the API client interface.
/// All networking goes through this protocol so the app can swap in
/// `MockAPIClient` for previews and tests without changing view models.
protocol APIClientProtocol: Sendable {
    /// Execute a request and decode the response body into `T`.
    /// Throws `APIError` on failure.
    func request<T: Decodable>(_ endpoint: APIEndpoint) async throws -> T

    /// Execute a request that returns no meaningful body (e.g., DELETE).
    /// Throws `APIError` on failure.
    func request(_ endpoint: APIEndpoint) async throws

    /// Execute a request and return the raw response bytes without envelope
    /// decoding. Used for binary endpoints such as the server-rendered
    /// invoice PDF (`GET /v1/invoices/:id/export`). Auth injection and the
    /// 401 → refresh → retry path still apply.
    func requestData(_ endpoint: APIEndpoint) async throws -> Data

    /// Preserve cursor metadata for lists that span multiple server pages.
    func requestPage<T: Decodable>(_ endpoint: APIEndpoint) async throws -> APIPage<T>
}

extension APIClientProtocol {
    /// Existing mock clients can model a single page through their normal request.
    func requestPage<T: Decodable>(_ endpoint: APIEndpoint) async throws -> APIPage<T> {
        APIPage(items: try await request(endpoint), nextCursor: nil)
    }

    func requestAllPages<T: Decodable & Identifiable>(
        _ endpoint: (String?) -> APIEndpoint
    ) async throws -> [T] {
        try await APIPageCollector.collect { cursor in
            try await requestPage(endpoint(cursor))
        }
    }
}

/// Production API client that communicates with the ProEstimate backend.
/// Handles token injection, response envelope unwrapping, ISO8601 date decoding,
/// snake_case mapping, and automatic token refresh on 401.
final class APIClient: APIClientProtocol {
    /// Shared singleton instance for the app.
    static let shared = APIClient()

    private let baseURL: String
    private let session: URLSession
    private let tokenStore: TokenStore
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    /// Single-flight coordinator for token refresh. Dedupes a burst of 401s
    /// so we only issue ONE `/auth/refresh` call when several requests race.
    /// Uses an actor rather than a thread-locking primitive because holding
    /// `NSLock` across `await` is a documented Swift-concurrency deadlock.
    private let refreshCoordinator = RefreshCoordinator()

    /// Called only when the server definitively rejects the session. The
    /// recipient must recheck this identity before changing UI/account state.
    var onUnauthorized: (@Sendable (UUID) -> Void)?

    init(
        baseURL: String = AppConstants.apiBaseURL,
        session: URLSession? = nil,
        tokenStore: TokenStore = .shared
    ) {
        self.baseURL = baseURL
        self.tokenStore = tokenStore

        // Configure a dedicated URLSession so we can tune timeouts.
        // Request timeout (30s) protects short REST calls; resource timeout (120s)
        // accommodates AI generation polling without hanging forever.
        //
        // We deliberately do NOT set `waitsForConnectivity = true`: that setting
        // makes requests block indefinitely when the device can't reach the
        // server (cold-start Railway container, flaky DNS, offline), which
        // caused the auth-gate splash to hang at launch.
        if let injected = session {
            self.session = injected
        } else {
            let config = URLSessionConfiguration.default
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 120
            config.httpMaximumConnectionsPerHost = 6
            self.session = URLSession(configuration: config)
        }

        // Configure encoder with snake_case keys for outbound requests.
        let enc = JSONEncoder()
        enc.keyEncodingStrategy = .convertToSnakeCase
        enc.dateEncodingStrategy = .iso8601
        encoder = enc

        // Configure decoder with snake_case keys for inbound responses.
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .useDefaultKeys // We use explicit CodingKeys
        // Custom date strategy: handles ISO8601 with and without fractional seconds.
        // JavaScript's toISOString() always produces fractional seconds (e.g. ".000Z")
        // which the default .iso8601 strategy cannot parse.
        //
        // The two formatters live as shared statics in `ISO8601DateParsing` rather
        // than locals captured here: `JSONDecoder` is `Sendable`, so the strategy
        // closure it stores must be `@Sendable`, and `ISO8601DateFormatter` is not
        // `Sendable` — capturing local instances would not compile under
        // `SWIFT_STRICT_CONCURRENCY = complete`. Referencing immutable statics
        // sidesteps the capture entirely.
        dec.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let dateString = try container.decode(String.self)
            if let date = ISO8601DateParsing.withFractionalSeconds.date(from: dateString) {
                return date
            }
            if let date = ISO8601DateParsing.withoutFractionalSeconds.date(from: dateString) {
                return date
            }
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Cannot decode date: \(dateString)"
            )
        }
        decoder = dec
    }

    // MARK: - APIClientProtocol

    func request<T: Decodable>(_ endpoint: APIEndpoint) async throws -> T {
        let data = try await performRequest(endpoint)
        return try decodeSuccess(data: data)
    }

    func request(_ endpoint: APIEndpoint) async throws {
        _ = try await performRequest(endpoint)
    }

    func requestData(_ endpoint: APIEndpoint) async throws -> Data {
        try await performRequest(endpoint)
    }

    func requestPage<T: Decodable>(_ endpoint: APIEndpoint) async throws -> APIPage<T> {
        let data = try await performRequest(endpoint)
        do {
            let envelope = try decoder.decode(APISuccessEnvelope<[T]>.self, from: data)
            return APIPage(items: envelope.data, nextCursor: envelope.meta?.pagination?.nextCursor)
        } catch let error as DecodingError {
            throw APIError.decoding(Self.describe(error, type: [T].self))
        }
    }

    // MARK: - Internal

    /// Build a URLRequest, execute it, and return the raw response data.
    /// Handles 401 by attempting a single token refresh before failing.
    private func performRequest(_ endpoint: APIEndpoint) async throws -> Data {
        let originalSession = tokenStore.sessionSnapshot
        let urlRequest = try buildRequest(endpoint, accessToken: originalSession.accessToken)
        let (data, response) = try await execute(urlRequest)
        if endpoint.requiresAuth {
            guard tokenStore.sessionIdentifier == originalSession.id else { throw CancellationError() }
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIError.network("Invalid response type")
        }

        if httpResponse.statusCode == 401, endpoint.requiresAuth {
            // Transient refresh failures propagate as network/server errors;
            // they must never clear an otherwise recoverable session.
            try await attemptTokenRefresh(for: originalSession)
            try Task.checkCancellation()
            let retrySession = tokenStore.sessionSnapshot
            guard retrySession.id == originalSession.id else { throw CancellationError() }
            let retryRequest = try buildRequest(endpoint, accessToken: retrySession.accessToken)
            let (retryData, retryResponse) = try await execute(retryRequest)
            guard tokenStore.sessionIdentifier == originalSession.id else { throw CancellationError() }
            guard let retryHTTP = retryResponse as? HTTPURLResponse else {
                throw APIError.network("Invalid response type on retry")
            }
            if retryHTTP.statusCode == 401 {
                onUnauthorized?(originalSession.id)
                throw APIError.unauthorized
            }
            return try handleHTTPResponse(retryHTTP, data: retryData)
        }

        return try handleHTTPResponse(httpResponse, data: data)
    }

    /// Execute a URLRequest and map transport errors to `APIError.network`.
    private func execute(_ request: URLRequest) async throws -> (Data, URLResponse) {
        do {
            return try await session.data(for: request)
        } catch let urlError as URLError {
            throw APIError.network(urlError.localizedDescription)
        } catch {
            throw APIError.network(error.localizedDescription)
        }
    }

    /// Process the HTTP status code and return data on success, or throw on error.
    /// On 401 we surface the server-supplied message (e.g. "Invalid email or
    /// password") rather than the generic "session expired" — the auth-flow
    /// endpoints (login, signup, apple/google sign-in) use 401 for credential
    /// failures and the user needs the real reason.
    private func handleHTTPResponse(_ response: HTTPURLResponse, data: Data) throws -> Data {
        switch response.statusCode {
        case 200 ... 299:
            return data
        case 400 ... 499, 500 ... 599:
            throw try decodeError(data: data)
        default:
            throw APIError.unknown("Unexpected status code: \(response.statusCode)")
        }
    }

    /// Build a URLRequest from an `APIEndpoint`.
    private func buildRequest(_ endpoint: APIEndpoint, accessToken: String? = nil) throws -> URLRequest {
        guard var components = URLComponents(string: baseURL + endpoint.path) else {
            throw APIError.network("Invalid URL: \(baseURL + endpoint.path)")
        }

        if let queryItems = endpoint.queryItems {
            components.queryItems = queryItems
        }

        guard let url = components.url else {
            throw APIError.network("Could not construct URL from components")
        }

        var request = URLRequest(url: url)
        request.httpMethod = endpoint.method.rawValue
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let timeout = endpoint.timeoutInterval {
            request.timeoutInterval = timeout
        }

        // Inject bearer token for authenticated endpoints.
        if endpoint.requiresAuth, let token = accessToken {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        // Encode the request body if present.
        if let body = endpoint.body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try encodeBody(body)
        }

        return request
    }

    /// Encode an `Encodable` body using a type-erased wrapper.
    private func encodeBody(_ body: any Encodable) throws -> Data {
        try encoder.encode(AnyEncodable(body))
    }

    /// Decode a success envelope and return the inner `data` payload.
    /// Preserves `DecodingError` context so support can diagnose schema mismatches.
    private func decodeSuccess<T: Decodable>(data: Data) throws -> T {
        do {
            let envelope = try decoder.decode(APISuccessEnvelope<T>.self, from: data)
            return envelope.data
        } catch let decodingError as DecodingError {
            throw APIError.decoding(Self.describe(decodingError, type: T.self))
        } catch {
            throw APIError.decoding(error.localizedDescription)
        }
    }

    /// Produce a concise, developer-friendly description of a `DecodingError`
    /// that identifies the exact key path and failure reason.
    private static func describe<T>(_ error: DecodingError, type _: T.Type) -> String {
        switch error {
        case let .typeMismatch(type, context):
            let path = context.codingPath.map { $0.stringValue }.joined(separator: ".")
            return "\(T.self): type mismatch at '\(path)' — expected \(type). \(context.debugDescription)"
        case let .valueNotFound(type, context):
            let path = context.codingPath.map { $0.stringValue }.joined(separator: ".")
            return "\(T.self): missing \(type) at '\(path)'. \(context.debugDescription)"
        case let .keyNotFound(key, context):
            let path = context.codingPath.map { $0.stringValue }.joined(separator: ".")
            return "\(T.self): missing key '\(key.stringValue)' at '\(path)'."
        case let .dataCorrupted(context):
            let path = context.codingPath.map { $0.stringValue }.joined(separator: ".")
            return "\(T.self): corrupted data at '\(path)'. \(context.debugDescription)"
        @unknown default:
            return "\(T.self): \(error.localizedDescription)"
        }
    }

    /// Decode an error envelope and return the appropriate `APIError`.
    private func decodeError(data: Data) throws -> APIError {
        do {
            let envelope = try decoder.decode(APIErrorEnvelope.self, from: data)

            // If the error includes a paywall payload, surface it as a paywall error.
            if let paywall = envelope.error.paywall {
                return .paywall(paywall)
            }

            // If the error includes field-level validation errors, surface them.
            if let fields = envelope.error.fieldErrors, !fields.isEmpty {
                return .validation(fields: fields)
            }

            return .server(code: envelope.error.code, message: envelope.error.message)
        } catch {
            return .unknown("Failed to decode error response")
        }
    }

    /// Concurrent 401s share one refresh for their original login session.
    /// A late 401 for an old access token reuses an already completed refresh.
    private func attemptTokenRefresh(for originalSession: TokenStore.SessionSnapshot) async throws {
        try await refreshCoordinator.refresh(sessionID: originalSession.id) { [weak self] in
            guard let self else { throw CancellationError() }
            try await self.performRefresh(for: originalSession)
        }
    }

    private func performRefresh(for originalSession: TokenStore.SessionSnapshot) async throws {
        let current = tokenStore.sessionSnapshot
        guard current.id == originalSession.id else { throw CancellationError() }
        if current.accessToken != originalSession.accessToken, current.accessToken != nil {
            return
        }
        guard let refreshToken = current.refreshToken else {
            onUnauthorized?(current.id)
            throw APIError.unauthorized
        }

        let endpoint = APIEndpoint.authRefreshToken(refreshToken: refreshToken)
        let request = try buildRequest(endpoint)
        let (data, response) = try await execute(request)
        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIError.network("Invalid response type during refresh")
        }

        if (200 ... 299).contains(httpResponse.statusCode) {
            let tokenResponse: TokenRefreshResponse = try decodeSuccess(data: data)
            if tokenStore.replaceTokens(
                for: current,
                accessToken: tokenResponse.accessToken,
                refreshToken: tokenResponse.refreshToken
            ) {
                return
            }
            // Logout may have revoked the old token while the server was
            // rotating it. Revoke the newly issued token too; never restore
            // credentials belonging to an ended or replaced login session.
            try? await self.request(.authLogout(refreshToken: tokenResponse.refreshToken)) as Void
            throw CancellationError()
        }

        let latest = tokenStore.sessionSnapshot
        guard latest.id == current.id else { throw CancellationError() }
        if latest.refreshToken != refreshToken, latest.accessToken != nil {
            // Another client using this TokenStore completed the rotation.
            return
        }
        if httpResponse.statusCode == 401 || httpResponse.statusCode == 403 {
            onUnauthorized?(current.id)
            throw APIError.unauthorized
        }
        // Rate limits, outages, transport and decoding failures remain
        // retryable. Only an explicit authentication rejection ends a login.
        _ = try handleHTTPResponse(httpResponse, data: data)
    }
}

// MARK: - Refresh Coordinator

/// Share a refresh within one session without allowing an old login's task
/// (or its cleanup) to interfere with a newly signed-in account.
private actor RefreshCoordinator {
    private var inFlight: [UUID: Task<Void, Error>] = [:]

    func refresh(sessionID: UUID, _ operation: @escaping @Sendable () async throws -> Void) async throws {
        if let task = inFlight[sessionID] {
            return try await task.value
        }
        let task = Task { try await operation() }
        inFlight[sessionID] = task
        defer { inFlight[sessionID] = nil }
        try await task.value
    }
}

// MARK: - Supporting Types

/// Shared ISO8601 parsers for the decoder's custom date strategy.
///
/// `ISO8601DateFormatter` is a reference type that is not `Sendable`, but both
/// instances here are configured exactly once and only ever read afterwards
/// (`.date(from:)` is a pure lookup that does not mutate the formatter), so
/// concurrent reads are safe. `nonisolated(unsafe)` documents that we have
/// reasoned about the safety manually rather than relying on the compiler, and
/// lets the `@Sendable` decode closure reference them without a capture.
private enum ISO8601DateParsing {
    nonisolated(unsafe) static let withFractionalSeconds: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    nonisolated(unsafe) static let withoutFractionalSeconds: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()
}

/// Response from the token refresh endpoint.
private struct TokenRefreshResponse: Decodable, Sendable {
    let accessToken: String
    let refreshToken: String

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
    }
}

/// Type-erased wrapper for encoding arbitrary `Encodable` values.
private struct AnyEncodable: Encodable {
    private let _encode: (Encoder) throws -> Void

    init(_ wrapped: any Encodable) {
        _encode = { encoder in
            try wrapped.encode(to: encoder)
        }
    }

    func encode(to encoder: Encoder) throws {
        try _encode(encoder)
    }
}
