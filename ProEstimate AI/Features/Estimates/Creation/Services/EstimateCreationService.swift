import Foundation

struct EstimateCreationService: EstimateCreationServing {
    private let apiClient: any APIClientProtocol
    private let sessionId: UUID

    private let router: EstimateDraftRouter

    init(apiClient: any APIClientProtocol = APIClient.shared, router: EstimateDraftRouter = .init()) {
        self.router = router
        self.apiClient = apiClient
        sessionId = TokenStore.shared.sessionIdentifier
    }

    func listClients() async throws -> [Client] {
        try await apiClient.requestAllPages { .listClients(cursor: $0) }
    }

    func createProject(request: ProjectCreationRequest) async throws -> Project {
        try requireSession()
        return try await apiClient.request(.createProject(body: request))
    }

    func createEstimate(project: Project, title: String, method: EstimateCreationMethod) async throws -> Estimate {
        try requireSession()
        switch method {
        case .manual:
            let body = EstimateCreationBody(projectId: project.id, title: title, deviceDraft: nil, allowCloudText: nil)
            return try await apiClient.request(.createEstimate(body: body))
        case .ai: return try await createAIEstimate(project: project, materials: [])
        case .template: throw APIError.validation(fields: ["template_id": ["Choose an estimate template."]])
        }
    }

    func createAIEstimate(project: Project, materials: [MaterialSpec]) async throws -> Estimate {
        try requireSession()
        let draft = try await router.draft(for: project, materials: materials)
        try requireSession()
        let body = EstimateCreationBody(projectId: project.id, title: nil, deviceDraft: draft, allowCloudText: draft == nil)
        return try await apiClient.request(.generateAIEstimate(body: body))
    }

    func createEstimateFromTemplate(projectId: String, title: String, templateId: String, requestId: String) async throws -> Estimate {
        try requireSession()
        return try await apiClient.request(.instantiateEstimateTemplate(id: templateId,
            body: EstimateTemplateCreationBody(projectId: projectId, title: title, requestId: requestId)))
    }

    private func requireSession() throws {
        try Task.checkCancellation()
        guard TokenStore.shared.sessionIdentifier == sessionId else { throw APIError.unauthorized }
    }

    func listEstimates(projectId: String) async throws -> [Estimate] {
        try await apiClient.requestAllPages { .listEstimates(projectId: projectId, cursor: $0) }
    }
}

private struct EstimateTemplateCreationBody: Encodable, Sendable {
    let projectId: String
    let title: String
    let requestId: String
    enum CodingKeys: String, CodingKey {
        case projectId = "project_id"
        case title
        case requestId = "request_id"
    }
}

struct EstimateCreationBody: Encodable, Sendable {
    let projectId: String
    let title: String?
    let deviceDraft: DeviceEstimateDraft?
    let allowCloudText: Bool?

    enum CodingKeys: String, CodingKey {
        case projectId = "project_id"
        case title
        case deviceDraft = "device_draft"
        case allowCloudText = "allow_cloud_text"
    }
}

extension APIError: EstimateCreationFailureClassifying {
    nonisolated var creationWriteIsUnconfirmed: Bool {
        switch self {
        case .network, .decoding, .unknown: true
        case let .server(code, _): ["INTERNAL_ERROR", "SERVICE_UNAVAILABLE", "TIMEOUT"].contains(code)
        case .unauthorized, .paywall, .validation: false
        }
    }
}
