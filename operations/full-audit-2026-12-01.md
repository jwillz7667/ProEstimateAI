# ProEstimate AI full audit (2026-12-01)

Scope: backend, iOS app, subscription and purchase flow, and every AI feature.

Branch audited: `claude/sharp-dirac-zc04m5`, built on `audit/ux-fixes-2026-11-21` (PR #57), which sits on `codex/railway-fal-migration` (PR #56). That stack is what runs in production and what shipped as iOS 1.0.10 (17). `main` is 96 commits behind it, so I didn't audit `main`.

## Bottom line

The backend builds, lints and passes every test. Purchases, restores, renewals and refunds are wired correctly end to end. AI generation has working fallbacks and refunds credits on failure.

The audit found 11 real defects and I fixed all of them on this branch. The serious ones:

- A revoked or out-of-credit DeepSeek key would sign users out of the app.
- Re-running an AI preview could empty a sent or approved quote.
- StoreKit signature checks accepted any Apple-issued certificate, not just App Store receipt-signing ones.
- A foreground restore could take Pro away from someone in Apple's billing grace period.

Five items need your decision or a check in App Store Connect or Railway (see "Needs you" below).

## Test results

| Check | Before | After |
| :-- | :-- | :-- |
| Backend `tsc` | pass | pass |
| Backend lint | 0 errors | 0 errors |
| Backend unit tests | 256 pass | 261 pass |
| Backend integration tests (real Postgres) | 292 pass | 295 pass |
| Backend `npm run build` | pass | pass |
| iOS build | last CI on PR #57: pass | not compiled here (no Xcode on Linux); CI will build it |

## Fixed in this branch

### AI

1. **A DeepSeek auth or billing error signed the user out.** `estimate-gen.ts` sent DeepSeek's own HTTP status back to the app. A 401 from DeepSeek became our 401, so iOS refreshed the token, got 401 again and logged out. It also showed DeepSeek's raw error text to users. Provider errors now come back as 502/503 with an `AI_PROVIDER_*` code. Bad credentials aren't retried. The details go to the server log only. Test added.
2. **AI estimates timed out on the phone while the server kept going.** iOS gave up after 30 seconds with no response. The server could spend about 3 minutes retrying DeepSeek, then save the estimate and charge the usage anyway. The user saw an error, tried again and got billed twice. The server now has a 105 second total budget, and iOS waits up to 115 seconds on this one endpoint (still under URLSession's 120 second hard cap).
3. **Company tax rate was sent to the AI in the wrong unit.** The stored rate is a percent (8.25) and the AI prompt expected a fraction, so it read "825%". A 0.5% rate became 50%. A company set to 0% tax got the 8.25% default, because 0 was treated as "not set". Both are fixed.
4. **Re-running a preview could wipe a sent or approved quote.** The auto-estimate reused the project's oldest estimate in any status and deleted its line items before checking whether it could be edited. On a sent quote, the delete went through, the insert was refused, and the quote ended up empty. Now the auto-estimate only reuses its own untouched draft, and the delete and insert run in one locked transaction. Integration tests added.
5. **Materials piled up on every regeneration.** Each new preview added another full set of selected materials, and the AI estimate priced all of them, including old "Labor - ..." rows as if they were materials. A new generation now deselects the previous set, and labor rows are kept out of the materials list.
6. **No timeout on the Google and PiAPI image calls.** A hung Google call blocked the fallback for up to 15 minutes, until the stuck-job sweeper ran. The Google call now has a 90 second timeout and each PiAPI request has 30 seconds.
7. **Bad model numbers could lose a whole material list.** A fractional `sortOrder` failed the database insert for every suggestion in that generation. Negative quantities and hours also got through. Both are now rounded or clamped.

### Subscriptions

8. **StoreKit signatures weren't pinned to App Store certificates.** Any certificate chain ending at Apple Root CA G3 was accepted, and other Apple-issued certificates (Apple Pay, for example) chain there too. That left room for a forged "Pro until 2099" transaction, and the App Store Server API backstop is off when its keys aren't set. The check now works like Apple's own `SignedDataVerifier`:
   - exactly 3 certificates
   - the root must be G3
   - the intermediate must be a CA
   - the receipt-signing marker `1.2.840.113635.100.6.11.1` must be on the leaf
   - the WWDR marker `1.2.840.113635.100.6.2.1` must be on the intermediate

   The new certificate parser gave identical results to Python's `cryptography` library on all 123 certificates tested. Unit tests added.
9. **A restore could cancel an active billing grace period.** Only Apple's webhook knows about grace periods. The app runs a silent restore on every foreground, which recalculated the expired period as `EXPIRED` and removed Pro access Apple had granted. A restore of the same period now keeps the grace period. A regression test fails without the fix and passes with it.
10. **Local StoreKit test config used a 3 day trial.** It now uses 1 week, matching App Store Connect.

### iOS and API contract

11. **The change orders list never loaded.** The backend sent `{ items, nextCursor }` as `data`, but iOS expects an array with the cursor in `meta.pagination`. It now matches every other list endpoint.
12. **Lists were silently cut off at 25 rows.** Estimates (by project and by client), proposals and pricing profiles only read the first page. The proposal check could also miss an existing proposal and create a duplicate. These now load every page.

## Checked and false positives

- **Tax on material line items and in the PDF.** One auditor reported a 100x tax error. That's wrong: `EstimateLineItem` converts percent to fraction in its own encoder and decoder, so the wire format is correct.
- Also verified working:
  - All iOS endpoints match a backend route.
  - Auth, envelope, date and decimal formats match.
  - Purchase flow: `appAccountToken` is set and `finish()` runs only after the server accepts.
  - The `Transaction.updates` listener starts at launch.
  - Webhook: signature checks, dedupe, out-of-order protection and 503-retry.
  - Usage credits are reserved and refunded atomically.
  - The stuck-generation sweeper works.
  - The AI JSON parsing is robust.

## Needs you

1. **Merge the stack.** PR #56 into `main`, then PR #57, then this branch. Until then, anyone who starts from `main` works on stale code.
2. **Set the App Store Server API keys on Railway** (`APP_STORE_ISSUER_ID`, `APP_STORE_API_KEY_ID`, `APP_STORE_API_PRIVATE_KEY`). Earlier ops docs say they're missing. They let the server double-check every transaction with Apple.
3. **Confirm in App Store Connect:**
   - Server Notifications V2 URL is `https://<api>/v1/commerce/webhooks/app-store` for both Production and Sandbox.
   - Both Pro products are in one group with the 1 week intro offer.
4. **Decide on the refresh-token grace window.** If a phone loses the response to a token refresh (bad signal, app backgrounded), it resends the old token. The server treats that as theft and logs the user out on every device. The fix is a short grace window for a just-rotated token. It needs a migration and slightly relaxes reuse detection, so it's your call.
5. **Decide how silent restore binds subscriptions.** The background restore on login sends every subscription on the device. The first ProEstimate account to sign in on a phone claims any subscription the server hasn't seen yet. After that, the real owner gets "bound to another user". Example: an employee signs into their own account on the owner's iPhone. The suggested fix is to bind unknown subscriptions only when someone taps Restore, and to add an admin unbind. This changes account policy, so it's not done.

Lower priority, not changed:
- A user who cancels and then resubscribes inside the app can see "canceled" until Apple's webhook arrives. Their access isn't affected.
- iOS sends the app account token as `purchase_attempt_id` instead of the real attempt id. The backend tolerates this.
- Apple safety rejections on images show "try again" even though a retry will be rejected again. The credit is refunded.
- No live end-to-end check: this sandbox can't reach the production API or the AI providers, and I don't have their keys. Before release, run a TestFlight pass covering:
  - purchase, restore and refund on a fresh account
  - one AI preview
  - one AI estimate
