# Cheapest reliable way to run Nano Banana for ProEstimate AI

Research date: 2026-12-01. Code read: `backend/src/lib/image-gen.ts`, `backend/src/lib/piapi-image-gen.ts`, `backend/src/config/env.ts`. No files edited.


> **Applied after this report (2026-12-01):** Nano Banana 2.1 now runs with `thinkingLevel: MINIMAL` by default (`GOOGLE_IMAGE_THINKING_LEVEL`, set to `default` to undo). If Google rejects that setting with a 400, the call retries once without it and stays on Google. Spot-check a few edits after deploy for quality. Vertex Flex with Nano Banana 2 Lite is not implemented: it needs the photo A/B test and a Vertex service account first.

## 1. Answer

The cheapest option that's safe to run a business on is Google first-party. Nothing from a reseller beats it once you account for sourcing risk. There are two steps.

**Today:** add `thinkingLevel: MINIMAL` to the existing Nano Banana 2.1 call. That brings a 1K edit from about **$0.049** (what the code pays now at default "medium" thinking) down to about **$0.036**. For 1,000 images a month that's about **$36** instead of about $49. It's a single config line, with no new vendor and no new auth.

**Cheapest once tested:** run Nano Banana 2 Lite (`gemini-3.1-flash-lite-image`) on Vertex AI Flex PayGo. Each Flex attempt gets a server-side cap of about 45-60s, and anything that times out or gets throttled is retried on Standard PayGo. Flex costs **$0.017 per image** (price verified on Google's pricing page), so 1,000 images cost **about $17 a month** if Flex serves everything, and up to about $34 if every job falls back. Two things gate this:
- An A/B on about 20 real job-site photos, because Lite is a weaker editor than 2.1.
- A Vertex service-account setup in place of the AI Studio key.

Every reseller under $0.03 sells below Google's own cost of about $0.034 to render one 1K image. None of them says where its capacity comes from, and they would be holding customers' home photos. At this volume the gap between the safe option and the cheapest gray option is roughly $15-30 a month. That isn't worth the shutdown and privacy risk.

## 2. Options ranked by cost per 1K edit (one ~1MP reference photo, ~500-token prompt, 1K output)

"Verified" means the price was read from the vendor's own rate table. "Snippet" means it came only from search-result text, because the vendor host was blocked in the research session.

| # | Option | Cost per unit | Price status | Genuine Google model? | Reliability / fits 120s | Terms risk | Payment | Integration effort here |
|---|---|---|---|---|---|---|---|---|
| 1 | ApiPass `nano-banana-2-1`, channel=starter | $0.009 ($0.045 if "auto" routes it off starter) | Snippet only | Unknown. The request example on its page still says `nano-banana-2` | Vendor itself says "limited quotas, subpar stability". No SLA | High | Prepaid credits | New async client. **Rejected** |
| 2 | Picsart API, Nano Banana 2 Lite | ~$0.009-0.015 (2 credits) | Snippet only. It's from a sample response, not a rate table, and it's below Google's cost | Probably (established company) | ~4s. Reference-photo input **not confirmed** on the Lite endpoint | Low (DPA, no training on inputs) | Credit packs from $5 | New REST client |
| 3 | **Vertex AI Flex PayGo, Nano Banana 2 Lite**, Standard fallback | **$0.017** ($0.034 on fallback; worst case about $0.051 if an aborted Flex call is also billed) | **Verified** (cloud.google.com/model-garden/pricing, 2026-12-01) | Yes | Flex is sheddable and its latency isn't published. Needs the Flex-then-Standard design. Global endpoint only | Low | Postpaid GCP invoice, no top-up | Medium: same `@google/genai` 1.46.0, `vertexai: true`, service-account JSON in a Railway env var, two Flex headers plus `X-Server-Timeout`, retry without headers |
| 4 | Atlas Cloud `nano-banana-2.1-developer/edit` | $0.018 "from" (floor or promo). **$0.05 confirmed** | Snippet | Unknown. Vendor says "cheaper and less stable" | No latency data. Trustpilot 1-3.5 | High | Prepaid, non-refundable, $10-25 minimum | New client. **Rejected** |
| 5 | AceDataCloud `nano-banana-2.1` | ~$0.019 flat | Snippet | Unknown. 2.1 has **no** ":official" channel there | No SLA. Trial accounts limited to 1 concurrent request | High | Prepaid credits | New client |
| 6 | Kie.ai Nano Banana 2.1 | $0.02 | Snippet | Unknown. Vendor says stability "may be slightly below official" | Mixed reviews (stuck jobs) | High | Prepaid credits | New client, same shape as PiAPI (task + poll + public URL) |
| 7 | PiAPI Nano Banana 2.1 (current fallback) | $0.03 | Snippet | Unknown (sourcing not disclosed) | In production already. See the timing issue in section 3 | Medium | Prepaid | **Already integrated**: set `IMAGE_PROVIDER_ORDER=piapi,google` to make it primary |
| 8 | Gemini API (AI Studio key), Nano Banana 2 Lite, Standard | $0.0341 | Verified (Vertex Standard table; Gemini API numbers match in snippets) | Yes | ~4.2s median, 0 failures in 70 runs (third party) | Low | Prepay, $5 minimum, credits expire after 12 months | One line: change the model constant to `gemini-3.1-flash-lite-image` (1K is the only size it supports) |
| 9 | **Gemini API, Nano Banana 2.1, thinking MINIMAL** | **$0.036** | Verified rates ($1.50/M in, $7.50/M text, $30/M image) | Yes | ~9.3s median (third party) | Low | Same prepay | One line: add `thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }` |
| 10 | Runware `google:nano-banana@2.1` | ~$0.036-0.044 (Google list price, no markup) | Snippet | Likely (Google Cloud case study, "Zero Data Retention" label) | Large host | Low-medium | Prepaid | New client |
| 11 | OpenRouter / Eden AI | ~$0.038-0.046 (list + 5.5%) | Snippet | Yes | OpenRouter has one provider, so Google 503s pass straight through | Low-medium | Prepaid credits | New client |
| 12 | fal.ai `nano-banana-2.1/edit` | ~$0.043-0.051 | Snippet | Yes (launch partner) | Good | Low (30-day I/O retention by default) | Prepaid | Partial: a fal client exists (`fal-image-gen.ts`) but it calls FLUX.2 Flash, not Nano Banana |
| 13 | **Current code**: Gemini API, 2.1, default (medium) thinking | ~$0.049 (range $0.044-0.057) | Computed from third-party thinking-token counts | Yes | 17-18s p50 (third party) | Low | Prepay | n/a |

## 3. Cheap knobs on the current Google integration

| Knob | Change | Saving per image | Notes |
|---|---|---|---|
| Thinking level | Add `thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }` to the `generateContent` config in `image-gen.ts` (exported by SDK 1.46.0) | ~$0.008-0.013 (about 20-25%) | This is the big one. Third-party tests saw 0 thinking tokens at minimal. DeepMind's preference figure is 1050 with thinking vs 1015 without, so there may be a small quality cost. Spot-check edits. Also roughly halves latency |
| Model | 2.1 to Lite on Standard | ~$0.002-0.005 | The image output price is the same ($30/M). Only input and text rates drop. Worth it for the 2x speed if quality holds, not for the money |
| Tier | Lite on Vertex Flex, with Standard fallback | ~$0.017 when Flex serves the request | Only discounted tier that runs synchronously. Google says 2.1 "does not support Flex", and the Gemini API (AI Studio) doesn't offer Flex for either model |
| Output size | Already `imageSize: "1K"` in both providers | None left | Don't go lower: the before/after slider needs the resolution |
| Edit modalities | `responseModalities: ["IMAGE"]` on edits instead of `["TEXT","IMAGE"]` | <$0.001 | Removes the billed text reply. Test that 2.1/Lite still accept it for edits |
| Prompt length | Trim from 500 to 250 tokens | ~$0.0004 on 2.1, ~$0.00006 on Lite | Not worth touching the prompt contract for |
| Input image downscale | Resize the reference before sending | ~$0 | Google bills a flat 1,120 tokens per input image regardless of pixels. Lowering media resolution saves at most ~$0.0013 and risks room geometry. Downscaling only helps upload time |
| Failed-call spend | Set a server-side timeout, and fix the fallback timing | Avoids double billing | Google 90s client timeout, then PiAPI up to 120s polling for 2.1, then up to 120s more for `nano-banana-2`, which may already be shut down. Worst case is about 5.5 minutes and up to three paid attempts. Shrink PiAPI's poll budget and drop or retarget its internal NB2 retry |
| Billing | Turn on AI Studio auto-reload, or move to Vertex postpaid | Prevents outages | At a $0 prepay balance every key on the account stops at once |
| Credits | Apply for Google for Startups Cloud credits | Up to 100% | $2k Start tier, $200k+ if funded. These credits apply on Vertex. A new $300 Free Trial does **not** cover Gemini (per Google's doc snippet) |

## 4. Rejected options and why

- **ApiPass starter ($0.009):** 73% below Google's own render cost. The vendor itself warns about stability. Model version and source are undisclosed, and the privacy policy is generic boilerplate from 2023.
- **Atlas Cloud Developer ($0.018 "from"):** the confirmed price is $0.05. The vendor calls the tier "less stable". Prepaid and non-refundable, with 7-day retention of customer images. Atlas's standard 2.1 Edit ($0.04-0.05) costs more than Google direct.
- **AceDataCloud:** the ¥0.10 price is for the old 2.5 model. Its 2.1 is only sold on a non-official channel, and no privacy policy was found.
- **Kie.ai, Unifically, ArgoLink ($0.02):** all are below Google's cost with no explanation. ArgoLink charges the same price at 1K and 2K, so its price doesn't track Google's per-token billing. Kie keeps media for 14 days. At most, Kie could be an A/B-tested replacement for the fallback, never the primary.
- **APIMart `-ext` routes and similar reverse-engineered channels:** these are browser-automation or cookie-reuse access. Google can cut them off at any time.
- **Batch (Gemini API or Vertex, ~$0.017-0.018):** up to 24h turnaround, which doesn't fit the 120s budget.
- **Vertex Priority (~$0.065):** about 1.8x Standard for latency you don't need.
- **Nano Banana 2 (`gemini-3.1-flash-image`, $0.067):** double the price of 2.1 and being replaced by it.
- **Picsart Nano Banana 2.1 (~$0.0386):** about 15% more than Google direct.
- **OpenRouter, Eden, fal, Segmind, WaveSpeed, LaoZhang, AIMLAPI ($0.038-0.104):** genuine or plausible, but all priced at or above Google direct. Use only if you want a contractually clean second provider and will pay for it (Runware is the best of that group).
- **Gemini API "Contributor Tier" and unpaid keys:** they allow Google to use submitted images. Not acceptable for customer home photos.

## 5. Still unverified

- **Vertex Flex latency for image requests.** No published figure, and the share of requests Flex sheds isn't quantified, so the blended cost could be anywhere from $0.017 to $0.034. Measure it with `usageMetadata.trafficType` (ON_DEMAND_FLEX) on real traffic.
- **Whether Flex for Lite is GA or Preview.** The billing SKUs exist (dated 2026-09-04), but the docs page was blocked.
- **Lite edit quality on room remodels.** No source tests geometry preservation. The ~80 Elo editing gap behind NB2 is a third-party claim.
- **Thinking default and token counts for 2.1.** The ~$0.049 "today" figure depends on third-party token counts at medium thinking. Check `usageMetadata.thoughtsTokenCount` on a few live calls to confirm what you actually pay.
- **Gemini API (ai.google.dev) prices** were read from search snippets. They match the Vertex table, which was fetched directly.
- **Billing for safety-filtered or no-image 200 responses.** It's not confirmed whether these still bill input and thinking tokens.
- **Whether a client-side abort of a Flex call is still billed.** Use `X-Server-Timeout` so expired calls end as server errors, which Google says aren't charged.
- **Every reseller price, sourcing claim and retention policy** came from search snippets. Vendor sites (piapi.ai, kie.ai, picsart.com, atlascloud.ai, apipass.dev, acedata.cloud, fal.ai, openrouter.ai) were blocked for direct fetch.
- **PiAPI's real upstream** and whether its internal `nano-banana-2` retry still works after NB2's reported 2026-10-29 shutdown.
- **A reported ~6.5% stall-then-503/504 rate** on paid Nano Banana requests since Oct 29. It's a single forum report on the Gemini API. Keep a non-Google fallback in `IMAGE_PROVIDER_ORDER` until it's confirmed or ruled out.
- **Google AI Pro/Ultra monthly Cloud credits ($10/$100).** Whether they can be used commercially is unverified.
