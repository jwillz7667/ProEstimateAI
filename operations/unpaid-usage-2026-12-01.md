# Unpaid API spend: what's leaking and how to stop it


> **Updates after this report (2026-12-01).**
> - Deploy the latest commit on `claude/sharp-dirac-zc04m5`, not `37a8cbb`. It includes everything below plus the Nano Banana change.
> - **Image provider is now Nano Banana only by default** (`IMAGE_PROVIDER_ORDER=google,piapi`). fal is no longer called, so `FAL_KEY` can be removed after the deploy. That removes the fal safety-rejection loop (leak #5) and shortens the worst-case chain to Google, then PiAPI 2.1, then PiAPI 2.
> - iOS 1.0.11 (build 18) is submitted for App Review. It includes the 115s AI estimate timeout and removes the unconditional "No payment is required" onboarding line.

## 1. Bottom line

People who haven't paid are spending your API credits mainly because the backend in production gives **every account a free 7-day Pro trial with no purchase**. Email signup has no verification, so anyone can create as many of these accounts as they want, from the app or from a script. Deleting an account and signing up again also hands out a fresh trial. On top of that, the production build has paid routes that any signed-in account can call, even with no trial: SerpAPI pricing and Google Places contractor search. It also has no per-account caps on Maps calls or on AI attempts that fail and get refunded.

Most of this is **already fixed on branch `claude/sharp-dirac-zc04m5` (HEAD `37a8cbb`) but has not been deployed**. The only deploy on record is `85f9761` (`operations/seven-day-trial-2026-11-09.md:15`). Railway has no GitHub auto-deploy (`operations/railway-migration.md:25`), so pushing the branch changed nothing in production.

"Production" below means the `85f9761` code. I checked it directly with `git show 85f9761:...`. I could not see live Railway state, so treat "live in prod" as "true for the last recorded deploy".

## 2. Ranked leaks

The dollar figures use per-call prices from `operations/cheaper-ai-providers-2026-12-01.md`. Nobody verified those prices, so treat the figures as rough upper bounds. "Max per abuser/day" assumes a script running flat out.

| # | Leak | Severity (prod) | Live in prod? | Fixed at HEAD? | Who can trigger | Paid APIs | Calls per action | Max spend per abuser/day | Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Every account gets a free 7-day Pro trial; signup has no email verification, captcha, or device check | Critical | Yes. In `85f9761`, `ensureAccountTrial` has no on/off switch | Yes. `ACCOUNT_TRIAL_ENABLED` defaults to false (`env.ts:41`, `account-trial.ts:21,55`), which also ends trials already running | Anonymous: any made-up email, Apple ID or Google account | fal, Google GenAI, PiAPI, DeepSeek, Google Maps, Resend | Preview: 1-4 image jobs + 2-6 DeepSeek. AI estimate: 1-3 DeepSeek. Caps are 5/day and 12/week of each, per account | Per account about $0.13/day typical, about $1.30/day worst case with fallbacks. Signup allows about 15 accounts/min per IP within the 200 req/min limit, so roughly $2-3k/day per IP as a theoretical ceiling. Real abuse is almost certainly far lower; section 6 shows how to measure it | Confirmed (2/2) |
| 2 | Maps routes have no per-account cap for trial accounts | High | Yes. `85f9761` `maps.routes.ts` has `requireMapsAccess` only | Yes. Trial off, plus `mapsDailyLimit` 80/day | Any trial account | Google Geocoding, Solar, Static Maps | Roof-scouting by address = Geocoding + Solar (2 calls). No cache | Only the global 200 req/min per IP applies, so up to about 400 Google calls/min per IP | Marked refuted, but the refutation was against HEAD. It is live in prod |
| 3 | `GET /v1/materials-pricing/project` and `/search` work for any signed-in account, including FREE with no trial | High (quota burn) | Yes. `85f9761` `app.ts:272`, `requireAuth` only | Yes. Unmounted in `b6ff260` | Any account | SerpAPI | 5-8 searches per `/project` request. Changing `zip_code` skips the cache | Up to about 1,600 searches/min per IP. No client uses these routes | Disputed: fixed at HEAD, live in prod |
| 4 | `GET /v1/contractors/search` works for any signed-in account | High (quota burn) | Yes. `85f9761` `app.ts:271` | Yes. Unmounted in `b6ff260` | Any account | Google Places Text Search (Enterprise field mask), no cache | 1 per request | Up to 200/min per IP. No client uses it | Marked refuted, but the refutation was against HEAD. It is live in prod |
| 5 | Failed and safety-rejected previews are refunded after providers already billed | High in prod, medium at HEAD | Yes. No attempt cap in `85f9761` | Partly. `aiPreviewDailyLimit` caps it at 15 attempts/day per account, but that limiter lets requests through if Redis errors | Any trial or paid account | fal, Google, PiAPI | Safety loop: 1 billed fal job per attempt, 0 quota used. Outage: up to 4 provider attempts per request | In prod, limited only by 5 jobs in flight at once and fal latency. At HEAD, at most 15 attempts/day per account | Confirmed (2/2) |
| 6 | Fallback chain multiplies cost: fal, then Google (2K in prod), then PiAPI 2.1, then PiAPI 2, with no circuit breaker. DeepSeek retries on any error | Medium | Yes, and at 2K in prod (about $0.065 Google, $0.04 + $0.08 PiAPI) | Partly. Fallbacks render at 1K now; the chain itself is unchanged | Anyone who gets past the AI gate | All image providers + DeepSeek | Up to 4 image jobs + 6 DeepSeek calls for one credit | Covered by #1 and #5 | Disputed (both voters agree it is real for entitled users) |
| 7 | Deleting the account and signing up again with the same email, Apple ID or Google ID resets the trial and all usage counters | Medium in prod | Yes, because the trial is on | Not exploitable while the trial is off. No tombstone record exists | Anyone with one real Apple ID, from inside the app | Same as #1 | A fresh 5+5/day per cycle | Same as #1 | Disputed |
| 8 | Invoice send has no subscription check and no limit, and it re-reads the client email, which anyone can edit | Low (cheap per email, but a deliverability risk) | Yes. `85f9761` `send()` never calls `assertCanCreateInvoice` | Yes. Gated, plus 40 emails/day per account. The recipient is still not locked at first send | Any account that created an invoice during its trial, indefinitely | Resend | 1 email (with PDF) per request | 200/min per IP in prod. The main risk is Resend suspending your sending domain | Disputed. The proposal re-send relay part is false even in prod: recipient and message are frozen |
| 9 | Website support chat is an anonymous DeepSeek proxy | Low to medium | Unknown. It depends on which web build is live (last record is `57af10d`). Older builds take the leftmost X-Forwarded-For, have no Origin check and no global cap | Mostly. Rightmost XFF, Origin allowlist, 1000/day global cap (in memory) | Anonymous | DeepSeek | 1 per POST, max_tokens 700 | About $0.0015 per call. Capped at about $1-3/day at HEAD; uncapped on older builds | Confirmed |
| 10 | AI estimate: 3 DeepSeek retries at 8192 tokens, refunded on any error, including validation failures the user can provoke | Low | Yes, with no per-account attempt cap | Partly. 15 attempts/day per account | Trial or paid | DeepSeek | 1-3 per request | At HEAD about 45 calls/day per account | Confirmed |
| 11 | iOS 1.0.10 gives up after 30s while the server keeps going, which invites a re-tap | Low | Yes | Server time budget is 105s; the 115s client timeout ships in 1.0.11 | Trial or paid | DeepSeek | Each re-tap counts against the 5/day cap | Cents | Confirmed |
| 12 | An extreme-aspect or multi-page reference photo skips fal and goes to Google | Low | Yes, and Google runs at 2K in prod | 1K now | Trial or paid; iPhone panoramas also trigger it | Google, PiAPI | 1 Google call instead of 1 fal call | Within the caps | Confirmed |
| 13 | AI preview is on by default when creating a project | Low (UX) | Yes | Client-side only | Trial or paid | Same as #1 | 1 generation | Within the caps | Disputed |
| 14 | Production accepts Sandbox (TestFlight) receipts as paid Pro | Low | Yes | No | Internal testers and App Review only | All | Normal Pro caps | Small | Confirmed |
| 15 | ADMIN_EMAILS matched on raw email; App Review grant never expires | Low | Yes | Partly | Only if an admin email is unregistered, or the review password leaks | Resend; AI within Pro caps | Small | Small | Disputed |
| 16 | The stuck-job sweeper can refund a job that is still running; deploys kill jobs in flight | Low | Yes | No | Nobody can trigger it on purpose | Image providers | 1 wasted image job per event | Negligible | Confirmed |
| 17 | `materials` array has no size limit and inflates prompts | Low | Yes | No | Trial or paid | Google input tokens, DeepSeek (disputed) | Same number of calls | Negligible | Confirmed |

## 3. Stop the bleeding now

Do these in order. None of them needs a new iOS build. iOS 1.0.10 follows whatever the server says, and paying users keep working: `readAccessEntitlement` returns the real Apple entitlement before it looks at any trial.

### Step 1: Railway variables, no deploy (takes minutes)

On the **API service** (`51b3f663-...`):
- **Unset `SERPAPI_API_KEY`.** In the deployed build, `lib/home-depot.ts:76-79` returns empty results when the key is missing. No client uses this route. This closes leak #3.
- **Unset `GOOGLE_PLACES_API_KEY`.** `contractors.service.ts:48-51` returns an empty list when the key is missing. No client uses this route. This closes leak #4.
- Optional: unset `PIAPI_API_KEY`. That cuts the worst case per preview from 4 image jobs to 2. The cost is that paying users get more failed previews when fal and Google are both down. Do this only if fallback spend shows up in the numbers.

On the **website service** (`5f67e8f7-...`): if you aren't redeploying the website today, unset `DEEPSEEK_API_KEY`. The support chat will return 503 and stop all of its DeepSeek spend. If you do redeploy it (step 4), keep the key and set `SUPPORT_CHAT_DAILY_MAX=200`.

**Do not rely on setting `ACCOUNT_TRIAL_ENABLED=false`.** That variable does not exist in the deployed `85f9761` code. It only works after step 3.

### Step 2: Provider dashboards, no deploy

- **Google Cloud console:** set per-day request quotas on Generative Language API, Geocoding, Solar and Maps Static, and add a billing budget alert. A quota sized for real paying usage caps the damage from leaks #1 and #2 today.
- **DeepSeek, fal, PiAPI:** these are prepaid. Turn off auto-recharge and keep a small balance until the deploy is done.
- **SerpAPI:** confirm the plan has no overage billing.

### Step 3: Deploy branch HEAD `37a8cbb` backend to Railway

Use the same Railway CLI procedure as before (`git archive` of tracked `backend/` files into a clean staging directory, then upload to the API service; see `operations/railway-migration.md:25`).

- **Before deploying:** confirm `ACCOUNT_TRIAL_ENABLED` is **not** set to `true` in Railway variables.
- **No database migrations** are needed. `git diff 85f9761 HEAD -- backend/prisma` is empty.

This one deploy brings:
- **Trial off** (`backend/src/config/env.ts:41`, `backend/src/lib/account-trial.ts:21,55`). Trials already running end immediately. Closes leaks #1 and #7, and #2 for non-payers.
- **Per-account daily caps** (`backend/src/middleware/rate-limit.middleware.ts:106-109`): previews 15, AI estimates 15, maps 80, emails 40. Closes most of leak #5.
- **Invoice send gated** (`invoices.service.ts:561`). Closes leak #8.
- **`/contractors` and `/materials-pricing` unmounted** (`app.ts:269-271`).
- **Google and PiAPI fallbacks at 1K.**
- **105s budget on AI estimates.**
- **The full-audit fixes.** One of them makes change orders load in 1.0.10, which was broken before.

Correction (2026-12-01): the login-offer copy in `PaywallDecision.swift:98-112` only appears when the server sends an account-trial end date, so that one disappears without an app update. The 1.0.10 onboarding page, however, hard-codes "Your account includes a 7-day Pro trial. No payment is required." (`OnboardingOfferPage.swift:77` at `7ad1771`). Only an app update (1.0.11) removes it.

**Check right after deploying:**
1. Sign up a brand-new test account. `GET /v1/commerce/entitlement` should show FREE.
2. `POST /v1/projects/:id/generations` on that account should return **402 PAYWALL_REQUIRED**.
3. A real paying account should still generate a preview.
4. `GET /v1/contractors/search` should return 404.

### Step 4: Deploy web at HEAD

Deploy the website from HEAD so the support chat hardening from `b6ff260` is live (`web/src/app/api/support/chat/route.ts`). Then set `SUPPORT_CHAT_DAILY_MAX` to about 200 and put `DEEPSEEK_API_KEY` back if you removed it in step 1.

### Step 5: Leave the unset keys unset

Even after the deploy, keep `SERPAPI_API_KEY` and `GOOGLE_PLACES_API_KEY` removed. That way a future re-mount of those routes can't spend anything.

## 4. Structural fixes for the next release

1. **Trial only through Apple.** Delete the account-trial code path entirely and rely on the App Store introductory offer. Apple allows one per Apple ID per subscription group, and it requires a payment method.
2. **If a free taste ever comes back:**
   - Make it small: 1-2 previews, no AI estimates, no maps.
   - Bind it to App Attest or DeviceCheck (DeviceCheck gives you 2 bits per device to mark "trial used").
   - Require a verified email.
   - Block disposable email domains.
3. **Keep a tombstone when an account is deleted.** Store SHA-256 hashes of the normalized email (Gmail dots and `+` tags folded), the Apple `sub`, the Google `sub` and the Apple `originalTransactionId`, along with the trial-used date and the last 30 days of AI usage counts. Check it in `ensureAccountTrial` and use it to seed the rolling caps. Mention it in the privacy policy.
4. **Email verification before email signup can use AI or send outbound email.** Add IPv6 /64 grouping and a disposable-domain blocklist to the signup rate limiter.
5. **Global daily spend circuit breaker per provider.** Keep a Redis counter per provider per UTC day with env budgets such as `FAL_DAILY_MAX`, `GOOGLE_IMAGE_DAILY_MAX` and `DEEPSEEK_DAILY_MAX`. Check it before each provider call, return 503 once it's hit, and alert. This caps total spend no matter how many accounts exist.
6. **Make spend limiters fail closed.** Use `passOnStoreError: false` on the `spend:*` limiters, and require `REDIS_URL` in production.
7. **Stop refunding after the provider has billed.**
   - Don't refund `ImageSafetyError` or failures after the job completed.
   - Record provider attempts and estimated cost on each `AIGeneration`.
   - Lower the 15/day attempt caps to about 8.
8. **Shrink the fallback chain.**
   - Fall back only on errors before submit or transport errors.
   - At most 2 paid image attempts per preview.
   - Cancel the PiAPI task on timeout.
   - Add a circuit breaker on 401/402/429 from any provider.
9. **DeepSeek retries:** retry only on 429, 5xx and timeouts, at most once, and never on `finish_reason=length`. In estimates, clamp the model's output (quantity, markup, validDays) instead of throwing and refunding.
10. **Smaller items:**
    - Lock the invoice recipient at first send.
    - Reject receipts where `environment !== 'Production'` in prod, except for an allowlist.
    - Match admin by verified identity, not raw email.
    - Give the APP_REVIEW_DEMO grant an `endsAt` date.
    - Add `.max(50)` on `materials` and `.max(200)` on its strings.
    - Normalize reference photos at upload.
    - Base the sweeper on a heartbeat column.
    - Let in-flight jobs finish on shutdown.
11. **iOS 1.0.11:** add a request id to AI estimates so the server can drop duplicates. Optionally turn AI preview off by default for Apple trial users.
12. **Delete dead code:** `modules/contractors`, `modules/materials-pricing`, `lib/home-depot.ts`, and the unused `APIEndpoint.swift` cases.
13. **Process:** merge the PR #56, #57 and branch stack into `main`, and write a deploy record (commit plus Railway deployment ID) for every API and web deploy. That way "what is in production" can be answered without guessing.

## 5. Refuted items and why

These four were refuted **against branch HEAD**. Two of them are still live in production until step 3 ships.

- **Contractor search (Google Places).** Unmounted in `b6ff260`. **Still mounted in `85f9761`** (`app.ts:271`, `requireAuth` only). Unsetting the key in step 1 closes it today. It appears as #4 above.
- **Maps uncapped for trial accounts.** At HEAD the trial is off and `mapsDailyLimit` allows 80/day per account. **In `85f9761` both protections are missing**, so it appears as #2 above.
- **"Rate limits are per IP only, no paid route has its own limiter."** False at HEAD: per-account `spend:*` limiters keyed on userId are on every paid route. Two points stand:
  - Every limiter fails open on Redis errors (`passOnStoreError: true`), and the ioredis client stops reconnecting after 10 tries.
  - IP-keyed limiters don't group IPv6 addresses, which helps mass signup.
  In `85f9761` the claim was largely true.
- **Forgot-password Resend spam.** At HEAD it is capped at 3 per address per hour. In prod it is limited only by the auth rate limit (30/min per IP). The cost per email is fractions of a cent, so this isn't what's draining your credits.

One voter refuted each of these items:
- **#7:** not exploitable while the trial is off.
- **#3:** fixed at HEAD.
- **#6:** non-payers are blocked once the trial is off.
- **#8:** gated at HEAD, and proposal re-sends are frozen to the original recipient and message.
- **#13:** the default only affects the app; the server gate decides spend.
- **#15:** admin status unlocks no AI.

All of these depend on HEAD being deployed. Until it is, the production behavior is the one described in the table.

## 6. What only production data can confirm

### Railway

- **Deployed commits.** Confirm which commit the API and the website are actually running. The API should show deployment `bf7805c1` from `85f9761` if nothing changed since.
- **Variables.** Check `ACCOUNT_TRIAL_ENABLED`, `REDIS_URL`, `FAL_KEY`, `GOOGLE_AI_API_KEY`, `PIAPI_API_KEY`, `GOOGLE_MAPS_API_KEY`, `GOOGLE_PLACES_API_KEY` and `SERPAPI_API_KEY` on the API service. Check `DEEPSEEK_API_KEY` and `SUPPORT_CHAT_DAILY_MAX` on the website service.
- **API logs.** pino-http logs one line per request in the form `METHOD url status`. Count these per hour and per day:
  - `POST /v1/auth/signup 201` and the Apple and Google sign-in routes
  - `DELETE /v1/users/me`
  - `/v1/maps/roof-scouting`, `/v1/maps/geocode`, `/v1/maps/static-image`
  - `/v1/contractors/search` and `/v1/materials-pricing/`. Any hits here are abuse, since no client calls these.
  - `POST .../generations`
- **Provider dashboards.** Compare daily DeepSeek tokens, fal jobs, Google billing by SKU, SerpAPI searches and Places calls against the database counts below. If providers show far more calls than the database has generations, the extra is refunded failures and fallbacks.

### SQL

Table and column names come from `backend/prisma/schema.prisma` (Postgres, quoted identifiers).

Things the queries can't see:
- Deleted accounts take their `UsageEvent` rows with them.
- Failed AI estimates have their usage event **deleted**, so they leave no row.
- Refunded previews remain as `quantity = 0`.
- `AIGeneration` has no userId. Each company has exactly one user, so it joins through `Project."companyId"`.

**Accounts created per day, by signup method:**
```sql
SELECT date_trunc('day', "createdAt") AS day,
       count(*) AS accounts,
       count(*) FILTER (WHERE "appleUserId" IS NOT NULL) AS apple,
       count(*) FILTER (WHERE "googleId" IS NOT NULL) AS google,
       count(*) FILTER (WHERE "appleUserId" IS NULL AND "googleId" IS NULL) AS email_password
FROM "User"
WHERE "createdAt" > now() - interval '60 days'
GROUP BY 1 ORDER BY 1;
```

**Current access state: paying vs Apple trial vs free account trial vs free:**
```sql
SELECT CASE
         WHEN ue."originalTransactionId" IS NOT NULL AND ue.status IN ('PRO_ACTIVE','CANCELED_ACTIVE','GRACE_PERIOD') THEN 'apple_paid_active'
         WHEN ue."originalTransactionId" IS NOT NULL AND ue.status = 'TRIAL_ACTIVE' THEN 'apple_intro_trial_active'
         WHEN ue."originalTransactionId" IS NOT NULL THEN 'apple_sub_lapsed'
         WHEN ue.status = 'ADMIN_OVERRIDE' THEN 'review_override'
         WHEN ue."accountTrialEndsAt" > now() THEN 'no_purchase_trial_active'
         WHEN ue."accountTrialStartedAt" IS NOT NULL THEN 'no_purchase_trial_expired'
         WHEN ue.id IS NULL THEN 'no_entitlement_row'
         ELSE 'free_never_trialled'
       END AS access_class,
       count(*) AS users
FROM "User" u
LEFT JOIN "UserEntitlement" ue ON ue."userId" = u.id
GROUP BY 1 ORDER BY 2 DESC;
```

**Trial conversion: how many free-trial accounts ever bought:**
```sql
SELECT count(*) FILTER (WHERE "accountTrialStartedAt" IS NOT NULL) AS got_no_purchase_trial,
       count(*) FILTER (WHERE "accountTrialStartedAt" IS NOT NULL AND "originalTransactionId" IS NOT NULL) AS trial_then_apple_sub,
       count(*) FILTER (WHERE "originalTransactionId" IS NOT NULL) AS any_apple_sub_ever
FROM "UserEntitlement";
```

**AI usage by who was paying at the time of each event.** This is the key query: it shows how much of your AI volume came from unpaid accounts.
```sql
WITH first_apple AS (
  SELECT ue."userId", min(se."createdAt") AS first_at
  FROM "SubscriptionEvent" se
  JOIN "UserEntitlement" ue ON ue.id = se."entitlementId"
  WHERE se."transactionId" IS NOT NULL
  GROUP BY 1
)
SELECT date_trunc('day', e."createdAt") AS day,
       e."metricCode",
       CASE
         WHEN fa.first_at IS NOT NULL AND e."createdAt" >= fa.first_at THEN 'apple_sub_or_apple_trial'
         WHEN ue."accountTrialStartedAt" IS NOT NULL
              AND e."createdAt" >= ue."accountTrialStartedAt"
              AND e."createdAt" <  ue."accountTrialEndsAt" THEN 'no_purchase_account_trial'
         WHEN ue.status = 'ADMIN_OVERRIDE' THEN 'review_override'
         ELSE 'other'
       END AS access_class,
       count(*) AS attempts,
       count(*) FILTER (WHERE e.quantity > 0) AS counted,
       count(*) FILTER (WHERE e.quantity = 0) AS refunded_after_failure
FROM "UsageEvent" e
LEFT JOIN "UserEntitlement" ue ON ue."userId" = e."userId"
LEFT JOIN first_apple fa ON fa."userId" = e."userId"
WHERE e."metricCode" IN ('AI_GENERATION','ESTIMATE_GENERATED')
  AND e."createdAt" > now() - interval '30 days'
GROUP BY 1,2,3 ORDER BY 1,2,3;
```

**Generations per day by outcome.** FAILED rows still billed providers.
```sql
SELECT date_trunc('day', g."createdAt") AS day, g.status,
       count(*) AS generations,
       count(*) FILTER (WHERE g."imageData" IS NOT NULL) AS with_image
FROM "AIGeneration" g
WHERE g."createdAt" > now() - interval '30 days'
GROUP BY 1,2 ORDER BY 1,2;
```

**Heaviest AI users in the last 7 days:**
```sql
SELECT u.id, u.email, u."createdAt" AS signed_up,
       CASE WHEN u."appleUserId" IS NOT NULL THEN 'apple'
            WHEN u."googleId" IS NOT NULL THEN 'google' ELSE 'email' END AS method,
       ue.status, (ue."originalTransactionId" IS NOT NULL) AS has_apple_sub,
       count(*) FILTER (WHERE e."metricCode" = 'AI_GENERATION') AS previews,
       count(*) FILTER (WHERE e."metricCode" = 'AI_GENERATION' AND e.quantity = 0) AS previews_refunded,
       count(*) FILTER (WHERE e."metricCode" = 'ESTIMATE_GENERATED') AS ai_estimates
FROM "UsageEvent" e
JOIN "User" u ON u.id = e."userId"
LEFT JOIN "UserEntitlement" ue ON ue."userId" = u.id
WHERE e."createdAt" > now() - interval '7 days'
GROUP BY 1,2,3,4,5,6
ORDER BY count(*) DESC
LIMIT 50;
```

**Throwaway-account patterns: email domains and plus-tags:**
```sql
SELECT split_part(lower(email), '@', 2) AS domain,
       count(*) AS accounts,
       count(*) FILTER (WHERE email LIKE '%+%@%') AS plus_tagged
FROM "User"
WHERE "createdAt" > now() - interval '30 days'
GROUP BY 1 ORDER BY 2 DESC LIMIT 40;
```

**Gmail aliases of the same person** (dots and `+` tags folded):
```sql
SELECT regexp_replace(replace(split_part(lower(email), '@', 1), '.', ''), '\+.*$', '')
         || '@gmail.com' AS normalized,
       count(*) AS accounts
FROM "User"
WHERE split_part(lower(email), '@', 2) IN ('gmail.com', 'googlemail.com')
GROUP BY 1 HAVING count(*) > 1
ORDER BY 2 DESC LIMIT 50;
```

**Plan limits actually in force.** Code changes to `PRO_PLAN_LIMITS` don't overwrite existing Plan rows, so check what the database holds:
```sql
SELECT code, "isActive", "featuresJson" FROM "Plan";
```

**What to look for:**
- A rising curve of email signups that never buy.
- Most `AI_GENERATION` and `ESTIMATE_GENERATED` events landing in `no_purchase_account_trial`.
- A high `refunded_after_failure` count.
- Clusters of Gmail aliases or disposable domains.

If those show up, leak #1 is confirmed as the main drain, and steps 1-3 in section 3 cut it off.