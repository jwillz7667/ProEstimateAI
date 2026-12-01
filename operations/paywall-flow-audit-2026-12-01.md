# Paywall and Trial Flow Audit: ProEstimate AI (1.0.10 live, 1.0.11 in review, backend 4bf8965)


> **Status after fixes (2026-12-01).**
> - **Backend deployed** (`ee0b5bd`, Railway deployment `9a5ad21d`): #8 review grant protected, #12 lapsed plan shows Free, #14 resubscribe shows active, #17 headlines, #18 relative reset time, billing-retry wording. Production smoke test passed.
> - **iOS 1.0.11 build 19** (replaces build 18 in review): #1 onboarding copy (already in 1.0.11), #2 paywalls over sheets and full-screen flows, #4 invoice send paywall, #5 background re-delivery after an unconfirmed purchase, #6 usage-cap wording for subscribers, #7 first entitlement load retries, #10 subscribers skip the onboarding plans page, #11 trial sentence only when eligible and not on Maps, #13 refresh on paywall close and on a server refusal, #15 login offer skipped when StoreKit already has a subscription.
> - **Left for the owner:** #3 (which account gets a subscription bought on a second account with the same Apple ID; a money/policy decision) and #16 (ADMIN_EMAILS accounts can use invoices without a subscription; intentional for staff, remove the two `isAdminUser` short-circuits if not wanted).
> - **Not changed on purpose:** the server's "Try Pro Free for 7 Days" TRIAL_OFFER copy. The app replaces any server trial headline with StoreKit-checked wording (`PaywallHostViewModel.displayHeadline`), so neutral server copy would hide the trial from eligible users.

## 1. Bottom line

The core gating works in both builds. Apple decides trial eligibility, and price and trial terms come only from StoreKit. Subscribers in every Pro state pass every gate, and expired, revoked and billing-retry users are treated as free.

The live 1.0.10 still tells every new install "Your account includes a 7-day Pro trial. No payment is required." That is false since today's deploy, and only shipping 1.0.11 removes it, so push 1.0.11 through review now.

The main flow bug in both builds is that paywalls and limit alerts raised inside sheets and full-screen flows don't show where the user tapped. That covers the New Estimate wizard, the estimate editor, proposal preview, change orders, and Settings opened from the Home avatar. Six other defects can be fixed or softened on the server today with no app update: the plan label, the subscriber cap message, the invoice-send dead end, the App Review grant guard, the second-account re-subscribe binding, and the cancel flag on re-subscribers.

## 2. State matrix

Each cell is **1.0.10 / 1.0.11**. OK = correct. BAD = defect (numbers refer to section 3). Partial = correct on some screens, broken on others. In the "Pro features" column, "Locked" means correctly locked for a free state.

| User state | Onboarding / login offer | Paywall on AI tap | Trial text shown | Upsell cards | Pro features |
|---|---|---|---|---|---|
| New free, intro-eligible | BAD (#1, #9) / OK | Partial (#2) / Partial (#2) | BAD (#1) / OK | OK / OK | Locked, OK / OK |
| Free, intro-ineligible | BAD (#1, #9) / OK | Partial (#2) / Partial (#2) | BAD (#1, #11) / Minor (#11) | OK / OK | Locked, OK / OK |
| Old account-trial user (now FREE) | BAD (#9; #1 on reinstall) / OK | Partial (#2, #4 on invoice send) / same | OK, but stale Pro UI if the app stayed open across the deploy (#13) / same | OK / OK | Locked, OK / OK |
| Apple trial (TRIAL_ACTIVE) | BAD (#1 and #10 on new install) / Minor (#10) | No paywall, OK; edge cases #5, #6, #7, #15 / same | OK (trial badge, days left) / OK | Hidden, OK / OK | Unlocked, OK (edge #7) / same |
| Pro active | BAD (#1, #10 on new install) / Minor (#10) | No paywall, OK; edge #6, #7, #15 / same | OK / OK | Hidden, OK / OK | Unlocked, OK (edge #7) / same |
| Canceled-active | BAD (#1, #10 on new install) / Minor (#10) | No paywall, OK; edge #6, #7 / same | OK / OK | Hidden, OK; re-subscribers mislabeled (#14) / same | Unlocked, OK / OK |
| Grace period | BAD (#1, #10 on new install) / Minor (#10) | No paywall, OK; edge #6, #7 / same | OK / OK | Billing banner with Update link, OK / OK | Unlocked, OK / OK |
| Billing retry (no grace) | Login offer shown (correct per policy) but on every cold launch, BAD (#9) / OK | Partial (#2) / Partial (#2) | Plain price OK; card mentions trial (#11) / same | Card routes to Settings billing fix, OK / OK | Locked, OK / OK |
| Expired / revoked | BAD (#9) / OK | Partial (#2) / Partial (#2) | Plain price OK; card mentions trial (#11) / same | Settings shows "Current Plan: Pro Monthly" next to Upgrade, BAD (#12) / BAD (#12) | Locked, OK; lags if it expires mid-session (#13) / same |
| App Review grant (ADMIN_OVERRIDE, APP_REVIEW_DEMO) | BAD (#1, #10 on new device) / Minor (#10) | No paywall, OK; at risk (#8) / same | #1 line on new device / OK | Hidden, OK / OK | Unlocked, OK; at risk (#8, #7) / same |

Notes on the matrix:
- "Partial (#2)": AI taps on pushed screens (Project Detail) open the paywall correctly. The same taps inside the New Estimate wizard, estimate editor, proposal preview, change orders, or the Settings sheet opened from the Home avatar do not show it in place.
- Manual projects and estimates stay free in every state and both builds (FeatureGateCoordinator.swift:154-156, entitlement-gate.ts:159, estimates.routes.ts:35).
- No screen in either build shows a 3-day trial. No screen shows account-trial copy (it needs source=ACCOUNT_TRIAL, which the server no longer emits), apart from the hardcoded 1.0.10 onboarding line (#1).

## 3. Defects, ranked

| # | Defect | Severity | Builds | Server fix for live app? |
|---|---|---|---|---|
| 1 | 1.0.10 onboarding promises a no-payment 7-day trial | High | 1.0.10 only | No |
| 2 | Paywall and limit alert can't appear over sheets or full-screen flows | High | Both | No |
| 3 | Re-subscribing from a 2nd account on the same Apple ID charges, and neither account gets Pro | Medium (money) | Server, both | Yes (owner decision) |
| 4 | Invoice "Send" now returns 402; app shows a dead-end error | Medium | Both (server-triggered) | Partly (message or policy) |
| 5 | Paid user stays locked if backend sync fails at purchase | Medium (rare) | Both | No (partial mitigation) |
| 6 | Subscriber at usage cap told "requires a Pro subscription" | Medium | Both | Partly (detail screen) |
| 7 | Subscribers treated as free when the entitlement fetch fails or is still loading | Low-Medium | Both | No |
| 8 | App Review grant can be overwritten by a StoreKit restore and then expire | Low-Medium | Server, both | Yes |
| 9 | 1.0.10 login offer on every cold launch and right after declining onboarding | Low-Medium | 1.0.10 only | No |
| 10 | Onboarding offer page shown to subscribers; "View Pro Plans" does nothing for them | Low | Both | No |
| 11 | AI-preview card always mentions a seven-day trial and also shows on the Maps paywall | Low | Both | No |
| 12 | Expired/revoked users shown "Current Plan: Pro Monthly" | Low | Server, both | Yes |
| 13 | Pro UI and client gates stay unlocked after access ends mid-session | Low | Both | No |
| 14 | In-app re-subscriber recorded as CANCELED_ACTIVE until a webhook arrives | Low | Server, both | Yes |
| 15 | Cold-launch login offer can flash for a subscriber whose server record lags | Low | Both | No |
| 16 | ADMIN_EMAILS accounts bypass invoice and watermark gates via API | Low | Server, both | Yes |
| 17 | Server feature-gate headlines ungrammatical ("Custom branding Requires Pro") | Low | Server, both | Yes |
| 18 | Usage-limit alert shows a raw UTC ISO timestamp | Low | Server, both | Yes |

### #1. 1.0.10 onboarding promises a no-payment 7-day account trial (High)
- **Who:** Anyone who signs in on a device for the first time on 1.0.10: new and free users, former account-trial users, expired users, and subscribers. The real harm falls on new and free users. The gate is a device-level UserDefaults flag (`onboarding.completed.v1`) that sign-out does not reset, so the page shows once per install or new device, not on every sign-in.
- **Screen:** OnboardingOfferPage, the last onboarding step.
- **What they see:** "Your account includes a 7-day Pro trial. No payment is required." Next comes the login offer with Subscribe or Apple's trial (payment method required), and then 402 paywalls on every AI tap.
- **What should happen:** No claim of a no-payment or account trial.
- **Evidence:**
  - iOS: `git show 7ad1771:"ProEstimate AI/Features/Onboarding/Views/OnboardingOfferPage.swift"`:77 (hardcoded literal); 7ad1771 AuthGateView.swift:19-28 (onboarding on flag only, no entitlement check); OnboardingStore.swift:20,35,42-45; 7ad1771 OnboardingFlowView.swift:42-45,74-81.
  - Backend: env.ts:51-54 (ACCOUNT_TRIAL_ENABLED default false); account-trial.ts:21,56 (no grant); entitlement-gate.ts:179-185 (402 for FREE).
  - Fixed at HEAD: OnboardingOfferPage.swift:76 reads "Eligible Apple Accounts can start Pro with a 7-day free trial...".
- **Server fix:** None. No server field drives this string, and neither build has a minimum-version gate. Turning ACCOUNT_TRIAL_ENABLED back on would make the line true but breaks today's policy.
- **Fix:**
  1. Release 1.0.11, with expedited review citing the incorrect trial claim.
  2. In a later build, add a server-driven minimum-version or force-update check.
  3. Correct operations/unpaid-usage-2026-12-01.md:78. It is right that the PaywallDecision account-trial copy disappears with the deploy, but it omits that this hardcoded onboarding line stays until 1.0.11 is live.

### #2. Paywall and limit alert can't appear over sheets or full-screen flows (High)
- **Who:** Free, new, intro-ineligible, expired, revoked and billing-retry users at any Pro gate inside a modal. Subscribers who hit a usage cap get the same problem with the limit alert, but only through a server 402.
- **Screens:**
  - New Estimate wizard (AI method), a full-screen cover from Home.
  - Estimate editor (Export PDF, Review & Send, Invoice, server 402s). It is only ever shown as a sheet, so every gate in it is affected.
  - Proposal preview.
  - Change order list and detail.
  - Settings opened from the Home avatar (Upgrade button, Company Branding logo). The Settings tab works.
- **What they see:** The tap does nothing. The paywall may appear later on whatever screen is underneath once the modal closes, or SwiftUI may drop it.
- **What should happen:** The paywall (or limit alert) opens immediately over the current screen.
- **Evidence:**
  - Root-only host: ProEstimate_AIApp.swift:180-199 (7ad1771 :176-195).
  - PaywallPresenter.swift:51-63 only sets state.
  - Call sites: EstimateCreationFlowView.swift:205-221; EstimateEditorView.swift:381-416; ProposalPreviewView.swift:104-107; ChangeOrderViews.swift:253-287; SettingsView.swift:353-356; CompanyBrandingView.swift:171-176.
  - Modal presenters: DashboardView.swift:29-33, 35, 60; ProjectDetailView.swift:194-203, 213-218.
  - Working counter-example with its own local host: ProjectCreationFlowView.swift:63-74, 200-203.
- **Server fix:** None.
- **Fix:**
  1. Add a reusable `.paywallHost()` modifier (a `.sheet(item:)` bound to the presenter's decision plus the limit `.alert`) and apply it at the root of EstimateCreationFlowView, EstimateEditorView, ProposalPreviewView, ChangeOrderListView, ChangeOrderDetailView and the sheet-presented SettingsView.
  2. Make only the top-most host bind, for example with a host stack in PaywallPresenter. As an alternative, present PaywallHostView from the top-most UIViewController.
  3. Keep the subscriber suppression in PaywallPresenter.
  4. On purchase complete, run the same entitlement and usage refresh the root does (ProEstimate_AIApp.swift:180-187). ProjectCreationFlowView's local host currently skips that refresh, so fix it there too.

### #3. Re-subscribing from a second account on the same Apple ID charges, and neither account gets Pro (Medium, money)
- **Who:** A FREE or EXPIRED account B whose Apple ID's earlier subscription is still bound to another live ProEstimate account A. Deleted accounts don't count, because deletion removes the binding (users.service.ts:109).
- **What happens:**
  1. B buys from the paywall. There is no intro offer for this Apple ID, so it is a full charge.
  2. Sync hits assertSubscriptionOwnership and returns 403 SUBSCRIPTION_BOUND_TO_OTHER_USER. B stays FREE and keeps seeing paywalls.
  3. Webhooks resolve account A by originalTransactionId, then fail with AccountMismatch because the signed appAccountToken belongs to B. The webhook returns 503 and Apple retries forever.
  4. Restore fails from either account. Renewals keep charging.
  5. The iOS alert tells the user to sign into the other account, which does not help.
- **What should happen:** The buyer's account gets Pro, or the user is warned before being charged.
- **Evidence:** commerce.service.ts:104-153 (no pre-purchase check), :327-338 and :416 (ownership check), :371-378 (AccountMismatch), :541-570 (webhook); commerce-webhook.controller.ts:59-63; StoreKitPurchaseCoordinator.swift:340-347; PurchaseAlert.swift:177-180.
- **Server fix:** Yes, no app update needed. It touches money, so the owner must sign off.
- **Fix:**
  1. In applyVerifiedTransaction: when the signed appAccountToken matches this user's PurchaseAttempt and the other claim on that originalTransactionId has no current access, move the binding. Clear originalTransactionId and storeProductId on the old row, zero its PRO buckets, and write a SubscriptionEvent on both accounts.
  2. In handleAppStoreWebhook: resolve the owner through the appAccountToken's PurchaseAttempt.userId before falling back to originalTransactionId. This also stops the 503 retry loop.
  3. In the next app build, correct the alert text.

### #4. Invoice "Send" now returns 402, and the app shows a dead-end error (Medium)
- **Who:** FREE users holding draft invoices from the old account trial (their trial ended at deploy), plus EXPIRED, REVOKED and billing-retry users with drafts.
- **Screen:** Invoice detail, "Send Invoice" button.
- **What they see:** An "OK"-only alert saying "This feature requires a Pro subscription." No paywall opens and there is no way to upgrade from there.
- **What should happen:** Gate the button before sending, and open the INVOICE_LOCKED paywall.
- **Evidence:**
  - Backend: invoices.service.ts:554-561 (send() now calls assertCanCreateInvoice, added in b6ff260; 7ad1771 had no gate), :35-47, :51-76; invoices.routes.ts:29.
  - iOS: InvoiceDetailView.swift:371-379 (no gate), :103-112 (alert); InvoiceDetailViewModel.swift:67-77 (catch-all); APIError.swift:65-66. The invoice code is identical in both builds.
- **Server fix:** Partial.
  - (a) Return the send error without the `paywall` object and with an actionable message, e.g. "Sending invoices needs Pro. Open Settings > Upgrade." APIClient.swift:291-306 then shows the server's message verbatim.
  - (b) Policy option: let non-Pro users mark an invoice sent without the server emailing the client.
  - Neither option can open the StoreKit paywall.
- **App fix:**
  - Call `featureGate.guardCreateInvoice()` before `markAsSent`.
  - Catch `APIError.paywall(decision)` and route it to `paywallPresenter.present`, as EstimateEditorView.swift:415 does.
  - Change the INVOICE_LOCKED `primary_cta_title` "Start Free Trial" (invoices.service.ts:41) to "View Pro Plans". It is not rendered today, but it should be right before the paywall is wired up here.

### #5. User who just paid stays locked if the backend sync fails at purchase (Medium, rare)
- **Who:** Someone buying or starting the Apple trial while the backend is unreachable or erroring, or an Ask to Buy approval that lands during an outage. Only intro-ineligible buyers are actually charged.
- **What they see:** A "delivery pending" alert whose only actions are Dismiss and a full Restore. The paywall and every Pro gate stay up until a foreground, a relaunch, or a manual Restore.
- **What should happen:** An "activating" state, with automatic retry.
- **Evidence:** StoreKitPurchaseCoordinator.swift:348-356; CommerceTransactionDelivery.swift:15-39; PaywallHostViewModel.swift:226-228, 248; PurchaseAlert.swift:170-171, 233-234; retries only at ProEstimate_AIApp.swift:121-130, 294-301. The relevant code is identical in both builds.
- **Mitigations already in place:**
  - The SUBSCRIBED webhook binds the purchase through the PENDING PurchaseAttempt (commerce.service.ts:541-567), so the server record heals on its own.
  - The paywall auto-closes once any refresh shows access (PaywallHostView.swift:124-130).
- **Server fix:** Not for the client behavior. Confirm that App Store Server Notifications v2 are configured for both production and sandbox, which shortens the window. Returning 503 instead of 400 changes nothing, because the client treats both the same.
- **App fix:**
  - Retry delivery of `Transaction.unfinished` with backoff, and again when NetworkMonitor reports a reconnect.
  - Add a "Retry activation" action that does not call AppStore.sync.
  - While a verified, unfinished Pro transaction exists, show "Activating your subscription" instead of the purchase buttons.

### #6. Subscriber at a usage cap is told "This feature requires a Pro subscription" (Medium)
- **Who:** Any Pro-access state at the AI estimate cap (5/day, 12/week, 20/month).
- **Screens and what they see:**
  - Project Detail "Generate with AI": an "Error" alert reading "This feature requires a Pro subscription.", with no reset time.
  - New-project wizard AI step (AI_GENERATION cap): the correct limit alert appears, but the text underneath says "Your project is saved. Restore or subscribe to use AI...".
- **What should happen:** The usage-limit alert, and no "subscribe" wording.
- **Evidence:**
  - iOS: ProjectDetailViewModel.swift:512-524 (catch-all, identical at 7ad1771); APIError.swift:65-66; ProjectDetailView.swift:99-111, 682-697; ProjectCreationViewModel.swift:596-598, 759-761; ProjectGeneratingStep.swift:36-37.
  - Backend: entitlement-gate.ts:101-138, 167-178; usage-limits.ts:39-41; estimates.service.ts:436-440.
  - The correct handling of the same endpoint already exists at EstimateCreationFlowView.swift:221.
- **Server fix (live app, detail screen only):**
  - For POST /v1/estimates/generate, catch the usage-limit PaywallError around gateAIAction (estimates.service.ts:436-440) and rethrow it as 429 USAGE_LIMIT_REACHED with a readable message and a relative reset time.
  - Trade-off: the New Estimate wizard would then show that message inline instead of as an alert.
  - Leave AI_GENERATION alone. The wizard's alert depends on its paywall payload.
- **App fix:**
  - Add `catch let APIError.paywall(decision) { generationPaywall = decision }` in generateAIEstimate. The existing onChange at ProjectDetailView.swift:95-98 then routes it to the presenter.
  - In the wizard, choose the failure text using `decision.placement.isUsageLimit`.

### #7. Subscribers treated as free when the entitlement fetch fails or is still loading (Low-Medium)
- **Who:** Any Pro state whose first entitlement fetch after launch fails or times out. The plain loading window only causes a brief flash, because the paywall auto-dismisses (PaywallHostView.swift:124-130).
- **What they see:** Hard paywalls on every Pro tap, and Settings showing "Free Starter" with an Upgrade button. A New Project wizard opened during this time keeps "Use AI" off. This lasts until the next foreground, a Restore, or a paywall-sheet dismissal. Restore does not help the App Review account, which has no receipt.
- **Not affected:** The Dashboard card (DashboardSubscriptionCard.swift:11) and the login offer (PaywallPresenter.swift:73), which both wait for a snapshot.
- **Evidence:** EntitlementStore.swift:21, 49-54, 92-94, 127-150 (snapshot stays nil on error, no retry); FeatureGateCoordinator.swift:95, 114, 126, 142, 164, 176, 188, 200; PaywallPresenter.swift:56; SettingsView.swift:347-356, 430-442; ProjectCreationFlowView.swift:80-84, 93-98; APIClient.swift:75-86.
- **Server fix:** None.
- **App fix:**
  - Add an unknown state: gates await `refresh()` (or let the server decide) instead of returning `.blocked` while the snapshot is nil.
  - Cache the last snapshot per user.
  - Retry with backoff and when NetworkMonitor reports a reconnect.
  - Hide Upgrade and show "Loading…" in Settings while the snapshot is nil.
  - Re-seed `shouldGenerateAI` when access turns on, unless the user has changed the toggle.

### #8. App Review grant can be overwritten by a StoreKit restore and then expire (Low-Medium)
- **Who:** The App Review demo account (ADMIN_OVERRIDE / APP_REVIEW_DEMO).
- **How it happens:** Both builds silently post `Transaction.currentEntitlements` to /restore on login and on foreground. If the reviewer's Apple ID holds an active sandbox subscription in this group that isn't bound to another ProEstimate user, the upsert replaces the grant and sets source to APP_STORE. One plausible way to get there: the reviewer bought on a test account and then deleted it (users.service.ts:104,109 removes that binding). The account stays Pro until the sandbox subscription lapses (minutes), then becomes EXPIRED, and reviewers see paywalls on the account the review notes call Pro. The grant has to be re-provisioned by hand.
- **Evidence:** commerce.service.ts:308, 415-428 (no guard), 332-337; entitlement-access.ts:14, 25-28; HEAD ProEstimate_AIApp.swift:293-300 (7ad1771 :272-279); StoreKitPurchaseCoordinator.swift:140-155.
- **Server fix:** Yes. In applyVerifiedTransaction, when current.status is ADMIN_OVERRIDE and current.source is APP_REVIEW_DEMO, record the event with applied:false and skip both the upsert and the usage-bucket changes.
- **Do now:** Confirm the production demo row is still ADMIN_OVERRIDE / APP_REVIEW_DEMO while 1.0.11 is in review.

### #9. 1.0.10 shows the login offer on every cold launch and right after declining onboarding (Low-Medium)
- **Who:** Every non-Pro state (free, former account-trial, expired, revoked, billing retry).
- **What they see:** The "Keep building with Pro" sheet on every cold start (not on return from background), and immediately after tapping "Continue with Free Plan" in onboarding. The sheet is dismissible.
- **Root cause:** Both `offeredLoginSession` and the session UUID live only in memory.
- **Evidence:** 7ad1771 PaywallPresenter.swift:27, 57-65; TokenStore.swift:17; 7ad1771 AuthGateView.swift:62-77; 7ad1771 OnboardingFlowView.swift:42-45, 74-81.
- **Fixed in 1.0.11** (commit 15707f8): PaywallPresenter.swift:30-40, 71-91; OnboardingFlowView.swift:48, 87-90; AuthGateView.swift:24-32, 80-86.
- **Server fix:** None without wrongly returning a Pro state. Ship 1.0.11.

### #10. Onboarding offer page shown to subscribers; "View Pro Plans" does nothing for them (Low)
- **Who:** Pro, Apple trial, canceled-active, grace and App Review accounts on a fresh install or new device.
- **What they see:** A Pro sales page, which in 1.0.11 says "Eligible Apple Accounts can start Pro with a 7-day free trial". Its CTA just runs `complete()`, and presentLoginOffer is suppressed for Pro, so the user lands in the app with no plans shown. For free users the CTA works, and the hedged 1.0.11 wording is acceptable for them.
- **Evidence:** AuthGateView.swift:16-34; OnboardingStore.swift:20,35; OnboardingOfferPage.swift:76, 101-105; OnboardingFlowView.swift:82-85; PaywallPresenter.swift:71-75.
- **App Review:** The risk is not new. 1.0.10 was approved with the same setup. Optionally add to the review notes that reviewers should create a new Sign in with Apple account to see subscription offers and Restore.
- **App fix:**
  - Once the first snapshot arrives, skip the offer page when `hasProAccess`.
  - Make `onStartTrial` present the paywall directly (`paywallPresenter.present(.loginOffer(...))`).
  - Show the trial sentence only when StoreKit reports `isEligibleForIntroOffer` and the intro offer is `.freeTrial`.
  - Add Restore Purchases and Manage Subscription to Settings for every user.

### #11. AI-preview card always mentions a seven-day trial and also shows on the Maps paywall (Low)
- **Who:** Intro-ineligible free, expired, revoked and billing-retry users; every free user who opens lawn or roof maps.
- **What they see:**
  - "AI previews are included with Pro / Start an eligible seven-day trial or subscribe." right next to "Subscribe Now" at the plain price.
  - The Maps paywall ("Measure Lawns & Scout Roofs") shows the same AI-preview card.
- **Context:** It is hedged with "eligible", but it is the only trial wording on this paywall that skips the eligibility check.
- **Evidence:** StarterCreditsExhaustedCard.swift:21, 26, 44; PaywallHostView.swift:56-58; PaywallHostViewModel.swift:57 (`isEligibleForTrial` not passed to the card), 346-352; FeatureGateCoordinator.swift:97, 163-171; ProjectDetailView.swift:592; backend feature-access.middleware.ts:34, maps.routes.ts:19.
- **Server fix:** No. The client gate blocks before any server call.
- **App fix:**
  - Pass `viewModel.isEligibleForTrial == true` into the card and drop the trial sentence when it is false.
  - Give Maps its own placement or copy, or hide the card for the Maps decision.

### #12. Expired and revoked users shown "Current Plan: Pro Monthly" (Low)
- **Who:** EXPIRED and REVOKED users, plus rows that become EXPIRED by date (lapsed PRO_ACTIVE, TRIAL_ACTIVE or CANCELED_ACTIVE, and a non-review ADMIN_OVERRIDE). Billing retry is not affected because it has its own Settings case.
- **Screen:** Settings > Subscription, where "Pro Monthly" or "Pro Annual" appears next to an Upgrade button. Access itself is correctly free.
- **Evidence:** Backend commerce.service.ts:418-427 (planId kept on lapse); commerce.dto.ts:144, 146-149, 176-177. iOS SettingsView.swift:442 (default branch of :430-445), Upgrade at :353-355; 7ad1771 SettingsView.swift:431.
- **Server fix:** Yes, fixes both builds. In toEntitlementSnapshotDto, return `current_plan_code = hasPaidAccess ? planCode : 'FREE_STARTER'`, and add `last_plan_code` if the old plan is wanted. Other readers of currentPlanCode are on Pro-only screens, so the change is safe.
- **Optional app hardening:** Show Free Starter in Settings when `!hasProAccess`.

### #13. Pro UI and client gates stay unlocked after access ends mid-session (Low)
- **Who:** A canceled-active subscription reaching its end, a grace period ending, or a former account-trial user who had the app open across today's deploy, all while the app stays in the foreground. Refunds and revocations are already covered by `Transaction.updates` (StoreKitPurchaseCoordinator.swift:233-248).
- **What they see:** The PRO or TRIAL badge, the "Pro trial active / Included until... No automatic charge" card, and open client-only gates such as Maps. Server-backed actions correctly get a 402 paywall. Closing that paywall does not refresh anything, so the stale UI stays until the next foreground.
- **Evidence:** EntitlementStore.swift:49-59; SubscriptionState.swift:38-45; entitlement-access.ts:8-29; PaywallHostView.swift:43-44, 97, 206-211 (close only dismisses); ProEstimate_AIApp.swift:176-188 (no onDismiss); DashboardSubscriptionCard.swift:80-83.
- **App fix:**
  - Add `onDismiss` to the root paywall sheet that refreshes entitlement and usage.
  - Also refresh when a blocking 402 arrives while `hasProAccess` is true.
  - Mirror the server deadlines locally: endsAt / renewalDate for PRO_ACTIVE and CANCELED_ACTIVE, gracePeriodEndsAt for GRACE_PERIOD.

### #14. In-app re-subscriber recorded as CANCELED_ACTIVE until a webhook arrives (Low)
- **Who:** A user who previously turned off auto-renew, lapsed, and then buys again in-app.
- **What they see:** Dashboard "Access until <date>." and status sheet "Subscription active · ends <date>". Access is correct. Usually corrected within minutes by the SUBSCRIBED webhook.
- **Cause:** Sync carries no renewal info, so deriveSignedState inherits the stored `isAutoRenewEnabled=false`.
- **Evidence:** commerce.service.ts:263, 270, 413, 415, 418; commerce.dto.ts:167-168; DashboardSubscriptionCard.swift:87-93; SubscriptionStatusView.swift:149-151.
- **Server fix:** Yes.
  - In deriveSignedState, inherit `isAutoRenewEnabled` only when `payload.transactionId === existing.latestTransactionId`. Otherwise use null/true, or read autoRenewStatus from App Store Server API Get All Subscription Statuses.
  - Repair existing CANCELED_ACTIVE rows whose latest event is a PURCHASED sync with no later AUTO_RENEW_DISABLED.

### #15. Cold-launch login offer can flash for a subscriber whose server record lags (Low)
- **Who:** A subscriber whose server row is still FREE (both the sync and the webhook failed, or after a DB migration).
- **What happens:** On cold launch, the login offer is decided from the bootstrap snapshot about 400ms after auth, before the parallel purchase reconcile finishes. The sheet flashes and then auto-dismisses. It happens once per lag episode, not on every launch.
- **Evidence:** ProEstimate_AIApp.swift:145-153, 257, 294-301; AuthGateView.swift:68-86, 161-162; PaywallPresenter.swift:71-84 (7ad1771 :59-62); PaywallHostView.swift:124-130.
- **App fix:**
  - Require a "purchases reconciled this session" flag in `isLoginOfferReady`, or skip the offer when `Transaction.currentEntitlements` holds a Pro product.
  - In 1.0.11+, record the 24h cap only after the subscriber check.
  - Moving the reconcile into bootstrap won't work as written, because it is guarded on isAuthenticated (:295).

### #16. ADMIN_EMAILS accounts bypass the invoice and watermark gates (Low)
- **Who:** Operator accounts listed in ADMIN_EMAILS, which is set in production (operations/railway-migration.md:78), with no Apple subscription.
- **What happens:** Invoice create, convert, send and change-order invoicing succeed through the API, and PDFs come out without a watermark. In the app these accounts still see paywalls, because the snapshot has no admin flag. This contradicts operations/subscription-gates-2026-10-30.md:7.
- **Evidence:** invoices.service.ts:55; pdf.service.ts:115 (used at :295, :572); change-orders.service.ts:410; lib/admin.ts:28-41.
- **Server fix:** Yes. Delete both `isAdminUser` early returns, and keep `isAdminUser` only for admin.middleware.ts:22.
- **Related:** Unverified email signup lets anyone claim an ADMIN_EMAILS address that hasn't been registered yet (already tracked as leak #15).

### #17. Server feature-gate headlines are ungrammatical (Low)
- **Text:** "Client approval links Requires Pro", "Custom branding Requires Pro", "Property maps Requires Pro".
- **Who sees it:** Only users whose cached snapshot says Pro while the server says no. In practice only the approval-link headline renders, via ProjectDetailView.swift:638-639, EstimateEditorView.swift:415 and ProposalPreviewView.swift:105. Maps and logo-upload 402s show the generic APIError text instead.
- **Evidence:** feature-access.middleware.ts:18-24, 31-34; PaywallHostViewModel.swift:333-343 (passes the headline through).
- **Server fix:** Yes. Pass an explicit headline per gate and reuse the client copy: "One-Tap Client Approval", "Brand Every Proposal", "Measure Lawns & Scout Roofs".

### #18. Usage-limit alert shows a raw UTC timestamp (Low)
- **What they see:** "...Capacity reopens at 2026-12-02T14:03:11.123Z." Only Pro-access states reach this alert.
- **Evidence:** entitlement-gate.ts:120; ProEstimate_AIApp.swift:189-199; ProjectCreationFlowView.swift:68-74, 201.
- **Server fix:** Yes. Use relative wording computed from `resetAt - now` ("in about 5 hours", "tomorrow"), and keep the `reset_at` field (:131).

### Minor copy (not defects, low priority)
- Subscribers still see "An active Pro subscription or trial is required." under the Use AI toggle (PhotosAndPromptStep.swift:83-84), "Generate with AI · Pro" (ProjectEstimatesSection.swift:50), and "Requires an active trial or subscription" (EstimateCreationFlowView.swift:148). Hide these when `hasProAccess`.
- StoreKit renders Apple's offer as "1-week free trial", while hardcoded copy elsewhere says "7-day" or "seven-day". Both are accurate but inconsistent. The trial and period strings in StoreKitCatalogService are English-only; the price is localized.
- The backend catalog lists Pro Annual at $199.99 with "Save 17%" (catalog-bootstrap.ts:100-105), but the App Store price is $149.99. iOS never shows the backend catalog. Align it for other clients.

## 4. Refuted, disputed and narrowed claims

**Refuted outright:** none.

**Disputed (split votes; treat as hardening, not user-facing):**
- *Server 402s carry an unconditional "Try Pro Free for 7 Days" / "Start Free Trial".* True in the payload (entitlement-gate.ts:25-31, 64-82; invoices.service.ts:41). No user sees it in either build: PaywallHostViewModel.swift:333-353 rewrites any trial headline or subheadline unless StoreKit confirms eligibility, and `primary_cta_title` is never rendered (StoreProductModel.swift:49-54). Optional server cleanup: neutral TRIAL_OFFER headline, and "View Pro Plans" as the INVOICE_LOCKED CTA.
- *BILLING_RETRY copy implies access continues.* Access is correct on both server and iOS. The warning never claims Pro continues, and it appears under "Payment issue, action needed" with an Update link. Optional server polish: change commerce.dto.ts:166 to "Update your payment method to restore Pro". For BILLING_RETRY, give the SUBSCRIBE_NO_TRIAL 402 an "Update Payment to Restore Pro" headline and keep the same placement.

**Narrowed or corrected claims from the confirmed defects:**
- #1 shows once per install or new device, not on every sign-in. The HEAD fix is at line 76, not 77.
- #3: webhooks do not give Pro to account A. They fail with AccountMismatch and 503 forever, so nobody gets Pro.
- #5: there is a manual in-session retry (Restore in the alert). The "return 503" server idea does nothing.
- #8: the trigger needs an active, unbound sandbox subscription on the reviewer's Apple ID. There is no evidence the production row is broken today.
- #10: "expired/revoked users see the offer page" is correct behavior, not a defect. The App Review rejection risk is not new in 1.0.11.
- #13: refunds and revocations are handled by Transaction.updates.
- #15: it does not repeat on every 1.0.10 cold launch. The first successful reconcile fixes the server row.
- feature-access.middleware.ts:264 does not exist. The Maps gate is at :34.

**Checked and correct in both builds:**
- The paywall takes price, eligibility and trial terms only from StoreKit. Ineligible users get "Subscribe Now" at the plain price.
- No 3-day text ships. Account-trial copy is dormant while source is never ACCOUNT_TRIAL.
- The client-gate subheadlines that say "Start a 7-day free trial" (FeatureGateCoordinator.swift:120, 148) are rewritten before display.
- All server 402 placements decode in both builds. Usage-limit 402s become an alert, not a paywall. Spend limiters return 429.
- Purchase and restore close the paywall, and every gate, badge and card updates without a restart (apart from #2's presentation issue).

## 5. Needs a device or sandbox test to confirm

1. **Production purchase path after the JWS tightening** (apple-storekit.ts:158-239, tested only against synthetic certificates): run one real sandbox purchase and one restore against production, and confirm Pro unlocks.
2. **Railway config:** confirm ACCOUNT_TRIAL_ENABLED is unset or "false". If it is "true", the "No payment is required" login-offer and status copy come back in both builds.
3. **App Review demo row:** confirm it is still ADMIN_OVERRIDE / APP_REVIEW_DEMO on PRO_MONTHLY, and that App Store Server Notifications v2 URLs are set for production and sandbox.
4. **#2:** on the minimum supported iOS and the current one, tap AI estimate in the New Estimate wizard, Invoice in the estimate editor, and Upgrade in the Settings sheet from the Home avatar. Record whether the paywall is dropped or queued until the modal closes.
5. **Eligibility rendering:** use a fresh sandbox Apple ID (eligible) and one that already used the intro offer, on both products. Check the badge, CTA, intro line, legal disclosure, and a non-English storefront (trial strings are English-only).
6. **1.0.10 on a fresh install** with a new account: confirm the onboarding line (#1) and the cold-launch login offer (#9). Repeat on 1.0.11.
7. **#6:** as a sandbox subscriber, run 5 AI estimates in a day from Project Detail and from the New Estimate wizard, and 5 previews in the new-project wizard.
8. **#4:** as an expired sandbox user with a draft invoice, tap Send Invoice.
9. **#5:** turn on airplane mode or block the API right after the Apple purchase sheet confirms; check recovery through Restore and through foreground. Repeat with Ask to Buy.
10. **#3:** two ProEstimate accounts on one sandbox Apple ID. Subscribe on A, let it lapse, then subscribe on B. Watch the sync 403, the webhook 503 loop, and restore from both accounts.
11. **#7 / #15:** cold launch a subscriber with the entitlement endpoint failing or slow (Network Link Conditioner). Check gates, Settings, the wizard's AI toggle, and whether the login offer flashes.
12. **#8:** sign into the demo account on a device whose sandbox Apple ID has an active, unbound subscription, let it lapse, and confirm whether the grant is lost.
