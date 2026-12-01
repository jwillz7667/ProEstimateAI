import SwiftUI
import UIKit

/// Shows paywalls and plan-limit alerts over whatever sheet or full-screen
/// flow is currently on top.
///
/// The app root presents `PaywallPresenter.activeDecision` as a SwiftUI
/// sheet, but a root sheet cannot appear while another sheet or
/// full-screen cover is up (the New Estimate wizard, estimate editor,
/// proposal preview, change orders, Settings opened from Home). Taps on Pro
/// features inside those screens used to do nothing. This helper presents
/// over the front-most modal instead; the root sheet is still used when no
/// modal is showing.
@MainActor
final class ModalPaywallPresenter: NSObject, UIAdaptivePresentationControllerDelegate {
    private weak var host: UIViewController?
    private var onDismiss: (() -> Void)?

    /// Present over the front-most modal if one is up. Returns false when only
    /// the root screen is showing, so the caller falls back to the root sheet.
    func presentIfModal(
        _ decision: PaywallDecision,
        locale: Locale,
        colorScheme: ColorScheme?,
        onDismiss: @escaping () -> Void
    ) -> Bool {
        guard host == nil, let presenter = Self.frontmostModal() else { return false }

        if decision.placement.isUsageLimit {
            let alert = UIAlertController(
                title: decision.headline,
                message: decision.subheadline,
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .cancel))
            presenter.present(alert, animated: true)
            return true
        }

        let view = PaywallHostView(
            decision: decision,
            onPurchaseComplete: nil,
            onClose: { [weak self] in self?.dismissPaywall() }
        )
        .environment(\.locale, locale)
        .preferredColorScheme(colorScheme)
        .tint(ColorTokens.primaryOrange)

        let controller = UIHostingController(rootView: view)
        controller.presentationController?.delegate = self
        host = controller
        self.onDismiss = onDismiss
        presenter.present(controller, animated: true)
        return true
    }

    private func dismissPaywall() {
        guard let host else { return }
        guard host.presentingViewController != nil, !host.isBeingDismissed else {
            finish()
            return
        }
        host.dismiss(animated: true) { [weak self] in self?.finish() }
    }

    /// Swipe-to-dismiss.
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish()
    }

    private func finish() {
        let callback = onDismiss
        onDismiss = nil
        host = nil
        callback?()
    }

    /// The top-most presented controller when a sheet or full-screen cover is
    /// up, skipping alerts and anything being dismissed. Nil when only the
    /// root screen is visible.
    private static func frontmostModal() -> UIViewController? {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
            .flatMap(\.windows)
        guard let root = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController,
              var top = root.presentedViewController, !top.isBeingDismissed else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        // Never stack a paywall on an alert; present from what is under it.
        while top is UIAlertController, let under = top.presentingViewController {
            if under === root { return nil }
            top = under
        }
        return top
    }
}
