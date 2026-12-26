import SwiftUI

/// Synthetic, unsaved diagnostics for TestFlight. Neither action has an API
/// client. Both inspect the same request type used by LiveGenerationService.
struct TestFlightAICheckView: View {
    @Environment(\.locale) private var locale
    @State private var running = false
    @State private var estimate: GenerationRequestBody?
    @State private var preview: GenerationRequestBody?
    @State private var failure: LocalizedStringKey?

    private let scope = String(localized: "Paint 400 sq ft of interior walls with two coats. Exclude trim and repairs.")

    var body: some View {
        List {
            Section {
                Text(scope)
                Button {
                    estimate = nil
                    preview = nil
                    failure = nil
                    running = true
                } label: {
                    if running {
                        ProgressView("Drafting on this device…")
                    } else {
                        Label("Run Apple Intelligence", systemImage: "sparkles")
                    }
                }
                .disabled(running)
                if let failure {
                    Text(failure).foregroundStyle(.secondary)
                }
            } header: {
                Text("Sample estimate")
            } footer: {
                Text("This check saves nothing and sends no requests to ProEstimate, DeepSeek or FLUX.")
            }

            if let estimate, let draft = estimate.deviceDraft {
                Section("Apple Intelligence result") {
                    Text(draft.overview)
                    ForEach(draft.materials.indices, id: \.self) { index in
                        let item = draft.materials[index]
                        LabeledContent(item.name, value: item.quantity.formatted() + " " + item.unit)
                    }
                    ForEach(draft.labor.indices, id: \.self) { index in
                        let item = draft.labor[index]
                        LabeledContent(item.name, value: item.hours.formatted() + " h")
                    }
                    flags(estimate)
                }
            }

            Section {
                Button("Inspect a FLUX request") {
                    preview = GenerationRequestBody(
                        prompt: scope, materials: nil, generatePreview: true,
                        imageOnly: true, deviceDraft: nil
                    )
                }
                .disabled(running)
                if let preview { flags(preview) }
            } footer: {
                Text("This shows what an explicit preview request would include. No image is generated or billed.")
            }
        }
        .navigationTitle("TestFlight AI check")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: running) {
            guard running else { return }
            defer { running = false }
            do {
                guard let draft = try await EstimateDraftRouter().draft(notes: scope, language: locale.identifier) else {
                    failure = "No usable draft. Check that Apple Intelligence is enabled, downloaded and available in your language."
                    return
                }
                try Task.checkCancellation()
                estimate = GenerationRequestBody(
                    prompt: scope, materials: nil, generatePreview: false,
                    imageOnly: false, deviceDraft: draft
                )
            } catch is CancellationError {
                return
            } catch {
                failure = "Apple Intelligence could not complete the sample. No cloud backup was used."
            }
        }
    }

    private func flags(_ request: GenerationRequestBody) -> some View {
        Group {
            LabeledContent("DeepSeek allowed") { request.allowCloudText ? Text("Yes") : Text("No") }
            LabeledContent("FLUX requested") { request.generatePreview ? Text("Yes") : Text("No") }
            LabeledContent("Preview ID included") { request.previewRequestId != nil ? Text("Yes") : Text("No") }
        }
    }
}
