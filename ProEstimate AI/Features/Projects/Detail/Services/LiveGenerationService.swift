import Foundation

/// Production implementation of `GenerationServiceProtocol` that delegates
/// AI generation operations to the backend REST API via `APIClient`.
final class LiveGenerationService: GenerationServiceProtocol, Sendable {
    private let apiClient: APIClientProtocol

    private let router: EstimateDraftRouter

    init(apiClient: APIClientProtocol = APIClient.shared, router: EstimateDraftRouter = .init()) {
        self.router = router
        self.apiClient = apiClient
    }

    // MARK: - GenerationServiceProtocol

    func startGeneration(
        project: Project, prompt: String, materials: [MaterialSpec]?,
        generatePreview: Bool, imageOnly: Bool
    ) async throws -> AIGeneration {
        try Task.checkCancellation()
        guard !imageOnly || generatePreview else { throw CancellationError() }
        let sessionId = TokenStore.shared.sessionIdentifier
        let draft = imageOnly ? nil : try await router.draft(for: project, prompt: prompt, materials: materials ?? [])
        try Task.checkCancellation()
        guard sessionId == TokenStore.shared.sessionIdentifier else { throw APIError.unauthorized }
        let body = GenerationRequestBody(
            prompt: prompt, materials: materials, generatePreview: generatePreview,
            imageOnly: imageOnly, deviceDraft: draft
        )
        return try await apiClient.request(.createGeneration(projectId: project.id, body: body))
    }

    func getGenerationStatus(id: String) async throws -> AIGeneration {
        try await apiClient.request(.getGeneration(id: id))
    }

    func listGenerations(projectId: String) async throws -> [AIGeneration] {
        try await apiClient.request(.listGenerations(projectId: projectId))
    }
}

// MARK: - Request Body

/// The ID is generated only for an explicit opt-in and stays the same
/// across transport/authentication retries of the encoded request.
struct GenerationRequestBody: Encodable, Sendable {
    let prompt: String
    let materials: [MaterialSpec]?
    let generatePreview: Bool
    let previewRequestId: String?
    let imageOnly: Bool
    let deviceDraft: DeviceEstimateDraft?
    let allowCloudText: Bool

    init(prompt: String, materials: [MaterialSpec]?, generatePreview: Bool,
         imageOnly: Bool, deviceDraft: DeviceEstimateDraft?) {
        self.prompt = prompt
        self.materials = materials
        self.generatePreview = generatePreview
        previewRequestId = generatePreview ? UUID().uuidString : nil
        self.imageOnly = imageOnly
        self.deviceDraft = deviceDraft
        allowCloudText = !imageOnly && deviceDraft == nil
    }
}
