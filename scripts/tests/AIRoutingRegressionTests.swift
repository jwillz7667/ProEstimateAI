import Foundation

// Compile real creation and generation services against an in-memory transport.
// No network, account, Apple Intelligence download or model call is required.
#if os(Linux)
extension String {
    init(localized value: String) { self = value }
}
#endif
enum APIError: Error {
    case network, decoding, unknown, server(code: String, message: String)
    case unauthorized, paywall, validation(fields: [String: [String]])
}
final class TokenStore {
    static let shared = TokenStore()
    var sessionIdentifier = UUID()
}
enum APIEndpoint {
    case createProject(body: any Encodable & Sendable)
    case createGeneration(projectId: String, body: any Encodable & Sendable)
    case getGeneration(id: String)
    case listGenerations(projectId: String)
    case createEstimate(body: any Encodable & Sendable)
    case generateAIEstimate(body: any Encodable & Sendable)
    case instantiateEstimateTemplate(id: String, body: any Encodable & Sendable)
    case listClients(cursor: String?)
    case listEstimates(projectId: String, cursor: String?)
}

protocol APIClientProtocol: Sendable {
    func request<T: Decodable>(_ endpoint: APIEndpoint) async throws -> T
    func requestAllPages<T: Decodable>(_ endpoint: (String?) -> APIEndpoint) async throws -> [T]
}
final class APIClient: APIClientProtocol {
    static let shared = APIClient()
    var writes: [[String: Any]] = []
    var endpoints: [String] = []
    func requestAllPages<T: Decodable>(_ endpoint: (String?) -> APIEndpoint) async throws -> [T] { [] }
    func request<T: Decodable>(_ endpoint: APIEndpoint) async throws -> T {
        let body: any Encodable
        let value: T
        switch endpoint {
        case let .generateAIEstimate(payload):
            endpoints.append("estimate")
            body = payload
            value = Estimate.sample as! T
        case let .createEstimate(payload):
            endpoints.append("manual")
            body = payload
            value = Estimate.sample as! T
        case let .createGeneration(_, payload):
            endpoints.append("generation")
            body = payload
            value = AIGeneration.sample as! T
        default: fatalError("Unexpected API request")
        }
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        let data = try encoder.encode(body)
        writes.append(try JSONSerialization.jsonObject(with: data) as! [String: Any])
        return value
    }
}

@main
@MainActor
struct AIRoutingRegressionTests {
    static var checks = 0
    static func check(_ value: Bool, _ message: String) {
        precondition(value, message)
        checks += 1
    }
    static func main() async throws {
        let sample = DeviceEstimateDraft(
            overview: "Paint", assumptions: "Clear work area", exclusions: "Repairs",
            materials: [.init(name: "Paint", unit: "gallon", quantity: 2, unitCost: 35)],
            labor: [.init(name: "Painting", hours: 8, hourlyRate: 60)]
        )
        let apple = EstimateDraftRouter { notes, language in
            precondition(notes.contains("20x12.5") && notes.contains("premium") && language == "en")
            precondition(!notes.contains("c-001") && !notes.contains("cl-001"))
            return sample
        }
        let api = APIClient()
        let direct = EstimateCreationService(apiClient: api, router: apple)
        _ = try await direct.createEstimate(project: .sample, title: "Kitchen", method: .ai)
        let request = api.writes[0]
        let draft = request["device_draft"] as! [String: Any]
        check(request["project_id"] as? String == Project.sample.id, "Wrong project")
        check(request["generate_preview"] == nil, "Direct estimates never render")
        check((draft["materials"] as! [[String: Any]])[0]["unit_cost"] as? Double == 35, "Wire material cost")
        check((draft["labor"] as! [[String: Any]])[0]["hourly_rate"] as? Double == 60, "Wire labor rate")
        let wizard = LiveGenerationService(apiClient: api, router: apple)
        _ = try await wizard.startGeneration(project: .sample, prompt: "Paint", materials: nil, generatePreview: false, imageOnly: false)
        check(api.writes[1]["generate_preview"] as? Bool == false, "Wizard needs explicit opt-in")
        check(api.writes[1]["device_draft"] != nil && api.writes[1]["preview_request_id"] == nil, "Device-only draft")
        check(api.writes[1]["allow_cloud_text"] as? Bool == false, "Device draft must not authorize a text backup")
        _ = try await wizard.startGeneration(project: .sample, prompt: "Paint", materials: nil, generatePreview: true, imageOnly: false)
        let preview = api.writes[2]
        check(preview["device_draft"] != nil && preview["generate_preview"] as? Bool == true, "Wizard with preview")
        check(UUID(uuidString: preview["preview_request_id"] as! String) != nil, "One request ID for the render")
        let never = EstimateDraftRouter { _, _ in fatalError("Unexpected model call") }
        _ = try await EstimateCreationService(apiClient: api, router: never).createEstimate(project: .sample, title: "Manual", method: .manual)
        check(api.endpoints.last == "manual" && api.writes[3]["device_draft"] == nil, "Manual save must skip AI")
        _ = try await LiveGenerationService(apiClient: api, router: never).startGeneration(
            project: .sample, prompt: "Render", materials: nil, generatePreview: true, imageOnly: true)
        let only = api.writes[4]
        check(only["image_only"] as? Bool == true && only["device_draft"] == nil, "Image-only must skip text")
        check(only["preview_request_id"] as? String != preview["preview_request_id"] as? String, "New preview needs a fresh ID")
        check(only["allow_cloud_text"] as? Bool == false, "A standalone FLUX request cannot authorize DeepSeek")
        let outgoing = GenerationRequestBody(prompt: "Paint", materials: nil, generatePreview: true, imageOnly: true, deviceDraft: nil)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let firstSend = try encoder.encode(outgoing)
        let secondSend = try encoder.encode(outgoing)
        check(firstSend == secondSend && outgoing.previewRequestId != nil, "Retries keep the original preview ID")

        let consent = EstimateBackupConsent()
        consent.appear()
        let unavailable = EstimateDraftRouter(consent: consent) { _, _ in nil }
        func decideNext(_ yes: Bool) {
            Task { @MainActor in
                while !consent.isPending { await Task.yield() }
                consent.decide(yes)
            }
        }
        decideNext(false)
        do {
            _ = try await EstimateCreationService(apiClient: api, router: unavailable).createAIEstimate(project: .sample, materials: [])
            fatalError("Declining the backup must stop")
        } catch APIError.validation { check(api.writes.count == 5, "No paid calls after declining") }
        decideNext(true)
        _ = try await EstimateCreationService(apiClient: api, router: unavailable).createAIEstimate(project: .sample, materials: [])
        check(api.endpoints.last == "estimate" && api.writes[5]["device_draft"] == nil, "Missing model selects server backup")
        decideNext(true)
        let invalid = EstimateDraftRouter(consent: consent) { _, _ in
            var draft = sample
            draft.labor[0].hours = .nan
            return draft
        }
        _ = try await LiveGenerationService(apiClient: api, router: invalid).startGeneration(
            project: .sample, prompt: "Paint", materials: nil, generatePreview: false, imageOnly: false)
        check(api.writes[6]["device_draft"] == nil && api.writes[6]["preview_request_id"] == nil, "Invalid local result uses text backup")
        let pending = Task { await consent.request() }
        while !consent.isPending { await Task.yield() }
        pending.cancel()
        check(await pending.value == false, "Cancellation releases pending approval")
        consent.disappear()
        check(await consent.request() == false, "No request after screen closed")
        for (index, write) in api.writes.enumerated() {
            check((write["allow_cloud_text"] as? Bool ?? false) == (index == 5 || index == 6),
                  "Cloud approval must apply only to the specific fallback write")
        }
        let slow = EstimateDraftRouter(timeout: .milliseconds(20)) { _, _ in
            try await Task.sleep(for: .seconds(10))
            return sample
        }
        check(try await slow.draft(notes: "Paint", language: "es") == nil, "Timeout uses backup")
        check(try await never.draft(notes: String(repeating: "a", count: 6_001), language: "en") == nil, "Scope is never truncated")
        for error in [DeviceDraftError.refused as any Error, CancellationError() as any Error] {
            let stop = EstimateDraftRouter { _, _ in throw error }
            do {
                _ = try await EstimateCreationService(apiClient: api, router: stop).createAIEstimate(project: .sample, materials: [])
                fatalError("Refusals/cancellation must stop")
            } catch APIError.validation { check(error is DeviceDraftError, "Refusal propagation") }
            catch is CancellationError { check(error is CancellationError, "Cancellation propagation") }
        }
        let changed = EstimateDraftRouter { _, _ in
            await MainActor.run { TokenStore.shared.sessionIdentifier = UUID() }
            return sample
        }
        do {
            _ = try await LiveGenerationService(apiClient: api, router: changed).startGeneration(
                project: .sample, prompt: "Paint", materials: nil, generatePreview: true, imageOnly: false)
            fatalError("Changed account must stop")
        } catch APIError.unauthorized { check(api.writes.count == 7, "No writes on cancelled, refused or stale work") }
        print("PASS: \(checks) AI routing checks")
    }
}
