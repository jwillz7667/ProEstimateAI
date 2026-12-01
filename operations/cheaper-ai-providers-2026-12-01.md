# Cheaper text and image AI for ProEstimate AI

Report date: 2026-12-01. I read the integration code directly. No price in this report was confirmed by a verifier: the sandbox blocked every vendor pricing host and the search budget ran out. Every number below comes from the researchers' search snippets. Figures marked **(computed)** are my own arithmetic on those numbers.


> **Read this first (added after review, 2026-12-01).**
> - **`deepseek-chat` retirement is disputed.** Third-party posts say DeepSeek retired the `deepseek-chat` name on 2026-07-24, but operations/railway-migration.md records live `deepseek-chat` output in production on 2026-10-30, and DeepSeek credits are still being spent. So it most likely still works (DeepSeek appears to forward it to V4 Flash). I did not hard-code a new name. The model is now the `DEEPSEEK_MODEL` env var (default `deepseek-chat`) in the backend and website, so you can switch on Railway after one test call.
> - **No price below was confirmed by a verifier.** The sandbox blocked every vendor pricing page, so all prices come from search snippets.
> - **Already applied:** fal output capped at 1,000,000 px; Google and PiAPI fallbacks render at 1K instead of 2K.
> - **Scale:** a fully capped paying Pro user costs about $0.30/month in AI. Switching providers saves cents per user. The money was going to unpaid users (see operations/unpaid-usage-2026-12-01.md), not to model choice.

## 1. Bottom line

**Text: don't switch providers yet. Fix the model id first.** All three call sites still send `deepseek-chat`, and DeepSeek reportedly retired that name on 2026-07-24. Your text AI may be failing in production right now. Point the code at `deepseek-flash` with thinking turned off. That is the same model family your prompts were tuned on, and it costs about $0.005 per text unit.

The cheapest option that survived verification is **gpt-oss-120b on Novita**, at about $0.0021 per unit, roughly 59% less **(computed)**. At your caps that saves about 6 cents per Pro user per month **(computed)**. It is a different model family and its speed is unproven against your 60s timeout, so treat it as an A/B candidate, not a switch.

**Image: keep fal FLUX.2 Flash Edit (about $0.010 per edit) as primary for now, and fix the fallbacks.** Both Nano Banana fallbacks render at 2K when you need about 1MP, and the most expensive provider is tried first.

The one image option that is meaningfully cheaper and plausibly good enough is **FLUX.2 [klein] 9B on Runware**, at about $0.0034 per edit (verifier says $0.003-0.005 is plausible). That is about 66% cheaper **(computed)**. It needs a new client, a license check and a photo A/B before it replaces anything.

**Scale check:** today a capped Pro user costs about $0.30/month in AI (about $0.10 text, $0.20 images) **(computed)**. Switching both to the cheapest candidates gets that to about $0.11 **(computed)**. Across 1,000 capped users that is about $300 down to $110 a month **(computed)**. The bigger risk to your bill is fal failing over to Google at 2K, which costs about 6.5x per image.

## 2. Current baseline cost

| Item | Cost per unit | Per Pro user per month at full cap (20 previews + 20 estimates) |
|---|---|---|
| Text: DeepSeek Flash via `deepseek-chat` (if it still works) | $0.0051-0.0055 blended (off-peak $0.0042, peak $0.0085) | $0.10-0.11 (range $0.085-0.17) **(computed)** |
| Image primary: fal FLUX.2 Flash Edit, 1MP in + 1MP out | $0.010 (could be $0.015-0.020 if fal rounds 1.047M px up to 2MP) | $0.20 (worst case $0.30-0.40) **(computed)** |
| Image text-to-image on fal (no photo) | $0.005 | n/a |
| Image fallback 1: Google Nano Banana 2.1 at 2K (as coded) | about $0.065 | $1.30 if every image landed here **(computed)** |
| Image fallback 2: PiAPI Nano Banana 2.1 at 2K | $0.04 (its internal nano-banana-2 retry is $0.08) | $0.80 if every image landed here |
| **Total, normal path** | | **about $0.30** **(computed)** |

How the units are defined:
- **Text unit:** 4.3k input + 6k output tokens. That is one preview's materials and labor calls plus one estimate.
- **DeepSeek peak hours:** reported as weekdays 01:00-04:00 and 06:00-10:00 UTC. In December that includes 5-8pm Pacific, so the blended cost could land nearer the peak figure.
- **Retries:** each retry bills again. The code allows up to 3 attempts.

## 3. Ranked options

The baseline used for "% saving" is $0.0051 for text and $0.010 for images **(computed)**.

### Text

| Rank | Model / provider | Cost per unit | % saving | Quality fit | Risks | Migration effort |
|---|---|---|---|---|---|---|
| 1 (pick) | DeepSeek V4.1 Flash, id `deepseek-flash`, thinking off | $0.0042 off-peak, $0.0085 peak, about $0.0055 blended | 0% (baseline) | Incumbent; prompts are tuned for it | The retired `deepseek-chat` id may already be failing. If thinking stays on, it bills reasoning tokens. Peak pricing. Price changed 3 times in 2026. Data processed in China. | Trivial: change a string in 3 files and add the thinking-off parameter |
| 2 | gpt-oss-120b on Novita | $0.0021 (corrected, with low-effort reasoning tokens) | about 59% **(computed)** | Plausible. Reasoning model from a different family. No construction-pricing eval. | Speed unverified (about 80 t/s would hit the 60s per-attempt timeout). Reasoning tokens count against `max_tokens`, so the 4096 cap on materials could truncate the JSON. Recommended temperature for gpt-oss is 1.0, and you run 0.2-0.3. | Drop-in OpenAI-compatible: new base URL, key and model id, plus `reasoning_effort: "low"` and higher `max_tokens` |
| 3 | gpt-oss-20b on Groq | $0.0024 (corrected) | about 53% **(computed)** | Weak. Small model, so expect miscalibrated unit prices and labor rates. Maybe OK for support chat. | Intermittent `json_validate_failed` reported in strict mode. Low-temperature loops are possible. Rate limits on lower tiers. | Drop-in OpenAI-compatible. Fast (about 1,000 t/s). |
| 4 | Qwen3-235B-A22B-Instruct-2507 on DeepInfra | $0.00399 (corrected; the $0.0009 listing looks stale) | about 22% **(computed)** | Good on paper, no reasoning overhead | Being retired at other hosts (availability marked false). Price listings conflict by about 4x. JSON mode unconfirmed. | Drop-in OpenAI-compatible |

**Refuted (do not use):**
- **gpt-oss-120b, DeepInfra base endpoint:** about 26-50 t/s. A 2-4k token estimate plus reasoning takes 45-170s, past the 60s per-attempt timeout. The Turbo endpoint fixes the speed but costs about $0.0042, so the saving is gone.
- **DeepSeek V4 Flash 0731, DeepInfra FP4:** about 35 t/s. Estimate and materials calls blow the 60s timeout. Only the labor call fits.

**Not verified, but worth a look if you want more candidates:**
- **DeepSeek V4 Flash 0731 on Novita, about $0.0023.** Same weights `deepseek-chat` used to route to, reportedly about 105 t/s, no peak surcharge. A researcher's top drop-in pick, but it was not run through verification.
- **qwen-flash ($0.0026), GPT-6 Luna ($0.00343), Claude Haiku 5.5 ($0.00343):** all unverified. Haiku rejects `temperature`, so it needs a Messages API adapter.

### Image

| Rank | Model / provider | Cost per unit | % saving | Quality fit | Risks | Migration effort |
|---|---|---|---|---|---|---|
| 1 (keep) | FLUX.2 [flash] Edit on fal | $0.010 | 0% (baseline) | In production. No remodel-specific benchmark. | Possible 2MP rounding. Safety rejections are terminal. 150s lifecycle cap vs 120s app budget. Commercial terms not re-checked. | None |
| 2 (A/B) | FLUX.2 [klein] 9B on Runware (`runware:400@2`, id unverified) | about $0.0034 (plausible $0.003-0.005) | about 50-70% **(computed)** | AA edit Elo 1015, above klein 4B (948) and Kontext dev (856). No room-geometry test. | Price comes from model-page examples, not a rate card. 9B weights are non-commercial, so Runware's commercial license must be confirmed. New, smaller vendor. Distilled model may drift on big swaps (roof, siding, full kitchen). | New client (Runware task API, not OpenAI-style) |
| 3 | FLUX.2 [klein] 4B on Runware (`runware:400@4` distilled) | $0.004 (corrected; the Base variant is about $0.009) | about 60% **(computed)** | Lowest-quality FLUX.2 option (Elo 948) | Geometry drift on complex swaps. Price varies with steps and resolution. | New client |
| 4 | Z-Image Turbo ControlNet on fal | $0.0065-0.013 (corrected; control-image billing unknown) | +35% to -30% **(computed)** | Not instruction editing. It re-renders the scene from a depth/canny map, so fixtures, lighting and the "my kitchen" look are lost. | Needs a separate full-scene prompt pipeline. Canny locks in job-site clutter. | Same fal client, new prompt style |
| 5 | FLUX 3 Image Klein (fal / Runware / WaveSpeed) | $0.009-0.016 (verifier gave no firm number) | +10% to -60% **(computed)** | Review flags collateral changes in edits, which is bad for structure preservation | Six weeks old. fal doubled the sibling endpoint's price a week after launch. On fal, `fal-image-gen.ts:65` only accepts `/fal-ai/flux-2/requests/` URLs. | Mostly the same fal client, but needs a code change |
| 6 | Ideogram 4.5 Precise Edit | $0.008 "Very low"; realistic shippable tier $0.03-0.06 | -200% to -500% at a shippable tier **(computed)** | Poor fit. It is a local editor, so a whole-room swap may take several billed turns. | Endpoint, parameters, terms and GA status all unverified | New client |
| Fallback fix | Nano Banana 2.1 direct, switched to 1K | about $0.037-0.05 (vs about $0.065 at 2K) | Not cheaper than primary. Cuts fallback cost by about a third. | Same model you use now | Thinking and text tokens are variable. A "thought images" billing question is open. | One-line change |
| Fallback fix | PiAPI Nano Banana 2.1 switched to 1K | $0.03 (vs $0.04 at 2K) | Fallback only | Same model | PiAPI prices come only from localized pages | One-line change |

**Refuted:** no image candidates.

## 4. Quality caveats and the eval to run before switching

Nobody found a benchmark for US residential construction pricing or for remodel-photo geometry. Leaderboard Elo and vendor claims are all there is. Don't switch either category without this test.

**Step 0 (today, 5 minutes):** send one curl to `api.deepseek.com/chat/completions` with your key and `model: "deepseek-chat"`. Also search production logs for `DeepSeek HTTP 400` or model-not-found errors. If the text AI is broken, that matters more than any cost decision.

### Text eval (20 estimate prompts)

1. **Prompts:** pick 20 real past jobs that span trades (kitchen, bath, roof, siding, lawn care, paint, flooring), 3 quality tiers and at least 5 regions or ZIPs. Use jobs where you know the real bid or have retail anchors.
2. **What to run:** for each, run the full preview (materials + labor) and the estimate through `deepseek-flash` (thinking off) and through the candidate (gpt-oss-120b on Novita, `reasoning_effort: "low"`). Run each prompt 3 times.
3. **What to record:**
   - first-try valid JSON rate
   - `finish_reason: "length"` count
   - retries used
   - p50/p95 latency per call
   - prompt, completion and reasoning tokens (real cost)
   - how often `clampMaterialCost` / `clampLaborRate` in `prompts/tier-bounds` fire. This is a free drift metric that is already in the code.
   - line-item totals vs your anchor
4. **Pass bar** (suggested): 100% valid JSON within the retry budget. p95 under 45s per attempt. Clamp rate no higher than DeepSeek's. Median estimate total within about 15% of the anchor. No missing trades or line items a contractor would flag.

### Image eval (20 job photos)

1. **Photos:** 20 real contractor photos. Use about 4 kitchens, 4 baths, 3 roofs, 3 siding/exterior, 2 lawns and 4 of your messiest job-site shots (clutter, bad light, odd angles).
2. **What to run:** fal FLUX.2 Flash vs Runware klein 9B (add klein 4B if you want the floor). Use the same prompt and the same about 1MP size.
3. **How to score:** blind side-by-side, scored by you and ideally one contractor:
   - Geometry: put each output in the before/after slider and check that walls, windows, rooflines and camera angle line up.
   - Did it change the finishes the prompt asked for?
   - Photoreal or obviously AI?
   - Artifacts or hallucinated fixtures
4. **Also log:** actual cost from each provider's response or invoice, latency, and safety rejections.
5. **Pass bar** (suggested): the candidate wins or ties on at least 17 of 20 photos, with zero catastrophic geometry failures (moved walls or windows, changed camera).

## 5. Code changes for the top picks

### Text: fix the id (do now)

- **The model string** is hardcoded in three places, not read from env:
  - `backend/src/lib/material-gen.ts:21`
  - `backend/src/lib/estimate-gen.ts:21`
  - `web/src/app/api/support/chat/route.ts:7` (Next.js edge route with its own env)

  Change `DEEPSEEK_MODEL = "deepseek-chat"` to `"deepseek-flash"`.
- **Thinking mode:** add the parameter that disables thinking to each request body. The exact parameter name for V4 tiers is **unverified**: check DeepSeek's API docs before shipping. After deploy, check the response `usage` for reasoning tokens to confirm thinking is really off.
- **Better: make the model and endpoint configurable** so the next swap is just an env change:
  - In `backend/src/config/env.ts`, add `DEEPSEEK_MODEL: z.string().default("deepseek-flash")` and `DEEPSEEK_BASE_URL: z.string().url().default("https://api.deepseek.com")`.
  - Read those values in both lib files. Mirror them in the web route's env.
- **Stale comments:** fix the comments at `material-gen.ts:16` and `estimate-gen.ts:17`. They still say `deepseek-chat` / "V3 alias".
- **Tests:** re-run `backend/src/lib/estimate-gen.test.ts` (it references the model and endpoint around line 164).

### Text: if gpt-oss-120b on Novita wins the A/B

- **Config:** same three files plus `env.ts`. Set the endpoint to Novita's OpenAI-compatible base (the researchers cite `api.novita.ai/openai`; confirm the full path), the model to `openai/gpt-oss-120b`, and add a `NOVITA_API_KEY` env var.
- **Request body:** add `reasoning_effort: "low"`. Raise `max_tokens` in `material-gen.ts` (currently 4096) so reasoning plus JSON doesn't truncate. Keep `response_format: { type: "json_object" }`.
- **Timeouts:** `REQUEST_TIMEOUT_MS = 60_000` in both files and `TOTAL_BUDGET_MS = 105_000` in `estimate-gen.ts` stay as they are. If the model can't fit them, it fails the eval.

### Image: cheap fixes, no provider change (do now)

- **Google fallback to 1K:** in `backend/src/lib/image-gen.ts`, change `imageSize: "2K"` to `"1K"` in the request config (around line 319). Also change the log field at about line 269.
- **Google edit mode:** consider switching the edit-mode `responseModalities: ["TEXT", "IMAGE"]` (about line 298) to `["IMAGE"]`. The text-to-image path already does this. Test that edits still return an image.
- **PiAPI to 1K:** in `backend/src/lib/piapi-image-gen.ts:286`, change `resolution: "2K"` to `"1K"`. That cuts it from $0.04 to $0.03, and the nano-banana-2 retry from $0.08 to $0.06.
- **fal rounding:** in `backend/src/lib/fal-image-gen.ts`, set `MAX_OUTPUT_PIXELS = 1_000_000` (currently `1024 * 1024`). That removes the chance fal bills a 1182x886 output as 2MP.
- **Optional, fallback order:** `generatePreviewImage()` in `image-gen.ts` (lines 141-236) tries fal, then Google, then PiAPI. At 1K, PiAPI ($0.03) is cheaper than Google ($0.037+). PiAPI's polling (up to 120s plus a nano-banana-2 retry) can blow the app budget, though, so only reorder if you also cap PiAPI to a single attempt.

### Image: if Runware klein 9B wins the A/B

- **New client:** create `backend/src/lib/runware-image-gen.ts`, modeled on `fal-image-gen.ts`:
  - Reuse its `imageSize()` sizing (cap 1,000,000 px, match the reference aspect).
  - Send an `imageInference` task with `positivePrompt`, `referenceImages` and width/height.
  - Use model AIR id `runware:400@2`. Confirm it in Runware's catalog.
  - Log the `cost` field Runware returns.
- **Env:** add `RUNWARE_API_KEY: z.string().min(1).optional()` to `backend/src/config/env.ts`.
- **Wiring:** in `image-gen.ts`, add a Runware block before the fal block, behind `env.RUNWARE_API_KEY`, and keep fal as the next fallback. Decide whether a Runware safety rejection is terminal, like `ImageSafetyError` is for fal.
- **Before turning it on:** get written confirmation that Runware's terms cover commercial use of klein 9B outputs.

## 6. Still unverified

- Whether `deepseek-chat` is actually retired and failing in production. Nobody made a live call.
- The current DeepSeek Flash id (`deepseek-flash` vs `deepseek-v4-flash`), whether thinking is on by default, and the parameter that turns it off.
- DeepSeek prices: $0.15 / $0.60 / $0.003 off-peak, doubled at peak. Also the peak windows, weekend/holiday treatment, and why InfoWorld reports a "10x" hike that these numbers don't show.
- fal FLUX.2 Flash $0.005/MP on input and output, and whether fal counts 1MP as 1,000,000 px or 1024². Also fal's commercial terms for Flash outputs.
- Google Nano Banana 2.1 rates: $30/M image output, $1.50/M input, $7.50/M thinking, 1,120/1,680 tokens per 1K/2K image. Also whether `gemini-nano-banana-2.1` is the official id, whether "thought images" are billed, and GA status.
- PiAPI's $0.03/$0.04/$0.09 and $0.06/$0.08/$0.12 prices (from non-English pages only), and whether failed or timed-out tasks are billed.
- Novita gpt-oss-120b: $0.05/$0.25, its throughput, and its JSON-mode and `reasoning_effort` support.
- Groq gpt-oss-20b at $0.075/$0.30, and Nebius at $0.05/$0.20.
- Qwen3-235B DeepInfra price ($0.071/$0.10 vs $0.09/$0.60), its retirement timeline, and JSON mode.
- Runware klein 9B and 4B per-edit cost at 1MP with a 1MP reference (example runs only), the `runware:400@x` ids, klein 9B commercial licensing through Runware, and the AA Elo figures (they differ between snapshots).
- Z-Image ControlNet control-image billing. FLUX 3 Klein's fal billing unit (flat vs per-MP). All Ideogram 4.5 tiers, endpoint and terms.
- Throughput figures used to refute the two DeepInfra text routes (26-50 t/s and 35 t/s). They come from the researchers, not re-measured.
- Any benchmark of construction-pricing accuracy or remodel geometry preservation, for any model. None exists in this research.
