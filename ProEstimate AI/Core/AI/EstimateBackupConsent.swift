import Foundation
import Observation

/// One decision per estimate, owned by the presenting screen. It is never
/// cached across jobs, users or workspaces.
@MainActor @Observable
final class EstimateBackupConsent {
    private var active = false
    private var pending: UUID?
    @ObservationIgnored private var answer: CheckedContinuation<Bool, Never>?
    var isPending: Bool { pending != nil }

    func appear() { active = true }
    func disappear() {
        active = false
        decide(false)
    }

    func request() async -> Bool {
        guard active, pending == nil, !Task.isCancelled else { return false }
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                answer = continuation
                pending = id
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.pending == id { self?.decide(false) }
            }
        }
    }

    func decide(_ approved: Bool) {
        let continuation = answer
        answer = nil
        pending = nil
        continuation?.resume(returning: approved && active)
    }
}

#if canImport(SwiftUI)
import SwiftUI

extension View {
    func estimateBackupPrompt(_ consent: EstimateBackupConsent) -> some View {
        self.onAppear { consent.appear() }
            .onDisappear { consent.disappear() }
            .alert("Use DeepSeek for this estimate?", isPresented: Binding(
                get: { consent.isPending }, set: { _ in }
            )) {
                Button("Use DeepSeek once") { consent.decide(true) }
                Button("Cancel", role: .cancel) { consent.decide(false) }
            } message: {
                Text("Apple Intelligence couldn’t prepare this draft. Allow ProEstimate to send the job description, measurements, materials, pricing settings and ZIP code to DeepSeek for this estimate? Photos are excluded.")
            }
    }
}
#endif
