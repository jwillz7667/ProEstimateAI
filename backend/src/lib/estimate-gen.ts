import { env } from '../config/env';
import { logger } from '../config/logger';
import { AppError } from './errors';
import { parseModelJson } from './llm-json';
import {
  clampLaborRate,
  clampMaterialCost,
} from './prompts/tier-bounds';
import {
  computeLaborFloor,
  floorBillableHours,
  resolveLaborMarkupPercent,
  roundUpBillableHours,
} from './labor-pricing';
import type { QualityTier } from './prompts/types';

// DeepSeek is OpenAI-compatible. `deepseek-chat` is the V3 alias and supports
// JSON-mode output. No SDK needed — the request shape is a standard chat
// completion over HTTPS, so we use native fetch to keep the dep surface small.
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const DEEPSEEK_MODEL = 'deepseek-chat';

/// Max attempts including the initial one — 3 tries covers the vast majority
/// of DeepSeek transient 5xxs; TOTAL_BUDGET_MS bounds the caller's latency.
const MAX_ATTEMPTS = 3;
/// Initial backoff; doubles each retry. 500ms, 1s, 2s.
const INITIAL_BACKOFF_MS = 500;
/// Per-attempt timeout so a hung TCP connection doesn't hold the request.
const REQUEST_TIMEOUT_MS = 60_000;
/// Whole-call budget across all attempts. The iOS client abandons any
/// request after 120s (URLSession resource timeout); finishing (or failing)
/// before that avoids a saved estimate the user never sees, followed by a
/// retry that bills a second generation.
const TOTAL_BUDGET_MS = 105_000;
/// Don't start another attempt with less than this left in the budget.
const MIN_ATTEMPT_MS = 20_000;

export type LineItemCategory = 'materials' | 'labor' | 'other';

export interface EstimateGenLineItem {
  category: LineItemCategory;
  name: string;
  description: string;
  quantity: number;
  unit: string;
  unitCost: number;
  markupPercent: number;
  taxRate: number;
}

export interface GeneratedEstimate {
  title: string;
  overview: string;
  lineItems: EstimateGenLineItem[];
  assumptions: string;
  exclusions: string;
  terms: string;
  contingencyPercent: number;
  validDays: number;
}

export interface EstimateGenMaterial {
  name: string;
  category: string;
  estimatedCost: number;
  unit: string;
  quantity: number;
}

export interface EstimateGenLaborRate {
  category: string;
  ratePerHour: number;
}

export interface EstimateGenPricingProfile {
  defaultMarkupPercent: number;
  contingencyPercent: number;
  wasteFactor: number;
  laborRates: EstimateGenLaborRate[];
}

export interface EstimateGenContext {
  // Project
  projectType: string;
  qualityTier: string;
  projectTitle: string;
  projectDescription?: string;
  squareFootage?: string;
  dimensions?: string;

  // Company — brand + defaults
  companyName: string;
  companyPhone?: string;
  companyEmail?: string;
  companyAddress?: string;
  companyWebsite?: string;
  defaultMarkupPercent?: number;
  /** Contractor's margin on labor; applied to every labor line. */
  laborMarkupPercent?: number;
  defaultTaxRate?: number;

  // Materials the user has selected — must appear in the output
  selectedMaterials: EstimateGenMaterial[];

  // Company-specific pricing (optional)
  pricingProfile?: EstimateGenPricingProfile;
}

/**
 * Generate a complete, client-ready estimate from project + company context
 * and any materials the user has already selected. The model is instructed to
 * produce a professional document (overview, line items across materials /
 * labor / other, assumptions, exclusions, terms) that could be handed to a
 * prospective customer as if a human estimator wrote it.
 *
 * The generator never creates DB records — it returns a structured object
 * that the estimates service converts into a real `Estimate` + line items.
 */
export async function generateEstimate(context: EstimateGenContext): Promise<GeneratedEstimate> {
  if (!env.DEEPSEEK_API_KEY) {
    throw new AppError(
      503,
      'AI_UNCONFIGURED',
      'AI estimating is not configured on this server. Please start a blank estimate.',
    );
  }

  const projectType = context.projectType.replace(/_/g, ' ').toLowerCase();
  const qualityTier = context.qualityTier.toLowerCase();

  const materialsBlock = context.selectedMaterials.length > 0
    ? context.selectedMaterials
        .map(
          (m, i) =>
            `  ${i + 1}. ${m.name} (${m.category}) — ${m.quantity} ${m.unit} @ $${m.estimatedCost.toFixed(2)}/${m.unit}`
        )
        .join('\n')
    : '  (no materials have been pre-selected — propose an appropriate primary list for this project)';

  const laborRatesBlock = context.pricingProfile?.laborRates?.length
    ? context.pricingProfile.laborRates
        .map((r) => `  - ${r.category}: $${r.ratePerHour.toFixed(2)}/hr`)
        .join('\n')
    : '  (no company-specific labor rates set — use competitive regional rates for the quality tier)';

  const markupPct = context.pricingProfile?.defaultMarkupPercent
    ?? context.defaultMarkupPercent
    ?? 20;
  const contingencyPct = context.pricingProfile?.contingencyPercent ?? 10;
  const taxRate = context.defaultTaxRate ?? 0.0825;

  const systemPrompt = `You are a senior estimator at "${context.companyName}". You are preparing a client-ready estimate for a prospective customer. The document will be presented as if written by a seasoned human professional — tone should be confident, warm, direct, and specific. Absolutely no emojis, no exclamation marks, no sales fluff, no industry jargon the homeowner wouldn't immediately understand.

COMPANY IDENTITY:
- Name: ${context.companyName}
${context.companyPhone ? `- Phone: ${context.companyPhone}\n` : ''}${context.companyEmail ? `- Email: ${context.companyEmail}\n` : ''}${context.companyAddress ? `- Address: ${context.companyAddress}\n` : ''}${context.companyWebsite ? `- Website: ${context.companyWebsite}\n` : ''}- Default markup: ${markupPct}%
- Default tax rate: ${(taxRate * 100).toFixed(2)}%
- Contingency: ${contingencyPct}%

PROJECT:
- Type: ${projectType}
- Quality tier: ${qualityTier}
- Title: "${context.projectTitle}"
${context.projectDescription ? `- Client's description: ${context.projectDescription}\n` : ''}${context.squareFootage ? `- Area: ${context.squareFootage} sq ft\n` : ''}${context.dimensions ? `- Dimensions: ${context.dimensions}\n` : ''}
SELECTED MATERIALS (the client has picked these — include every one as a line item with the exact quantity and unit cost listed, then add any supporting materials the job actually needs: fasteners, adhesives, caulk, trim, shims, patch drywall, sealant, paint, tape, drop cloths):
${materialsBlock}

COMPANY LABOR RATES:
${laborRatesBlock}

RULES:
- Include EVERY selected material as a materials line item at the given quantity and unit cost. Apply ${markupPct}% markup unless specialty-priced.
- Consolidate related work into one line where possible — this keeps the estimate under ~22 total line items. Group rough-in tasks, group finish work, group cleanup + punch list. Quality over quantity.
- Add labor tasks that actually happen on a ${projectType} job: protection, demo, rough-in, installation, finish, cleanup. Use company labor rates where provided; otherwise honest regional rates for ${qualityTier} tier.
- Add relevant "other" line items: permits, dumpster, site protection, disposal, deliveries.
- Materials are taxed at ${(taxRate * 100).toFixed(2)}% — express taxRate as the fraction ${taxRate.toFixed(4)}. Labor is not taxed (taxRate = 0). Tax goods in "other", not services.
- Match pricing language to quality tier: luxury = Kohler/KitchenAid/custom millwork; premium = Delta/Moen/LifeProof; standard = Home Depot/Lowe's value lines.
- Descriptions: one short, concrete sentence. No filler. Overview ≤ 3 sentences. Assumptions, exclusions, terms ≤ 2 sentences each.
- No emojis, no exclamation marks, no preamble, no markdown.

OUTPUT SHAPE — produce a single JSON object matching this exact schema:
{
  "title": "short, presentable estimate title — not a generic placeholder",
  "overview": "2 to 4 sentences of scope-of-work prose written directly to the client. No bullet points.",
  "lineItems": [
    {
      "category": "materials" | "labor" | "other",
      "name": "Specific item name",
      "description": "One line of helpful detail",
      "quantity": 0,
      "unit": "sq ft" | "linear ft" | "each" | "hour" | "lot" | "gallon" | "box" | "sheet" | "bundle" | "roll" | "bag" | "set",
      "unitCost": 0.00,
      "markupPercent": 0,
      "taxRate": 0.0
    }
  ],
  "assumptions": "what you are assuming about permits, access, schedule, substrate condition, subfloor, existing plumbing, etc.",
  "exclusions": "what is explicitly NOT included (structural changes, asbestos / lead abatement, permit fees if owner pulls, relocation of fixtures, etc.)",
  "terms": "payment schedule, warranty period, change-order policy. Professional, concise, fair.",
  "contingencyPercent": ${contingencyPct},
  "validDays": 30
}

Respond with ONLY the JSON object. No markdown fences, no preamble, no trailing commentary.`;

  logger.info(
    {
      projectType,
      qualityTier,
      companyName: context.companyName,
      materialCount: context.selectedMaterials.length,
      provider: 'deepseek',
    },
    'Generating AI estimate'
  );

  const raw = await callDeepSeekWithRetry(systemPrompt);

  return normalizeGenerated(raw, context);
}

// ---------------------------------------------------------------------------
// DeepSeek transport with retry/backoff
// ---------------------------------------------------------------------------

async function callDeepSeekWithRetry(prompt: string): Promise<unknown> {
  let lastErr: unknown;
  const deadline = Date.now() + TOTAL_BUDGET_MS;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const remaining = deadline - Date.now();
    if (attempt > 0 && remaining < MIN_ATTEMPT_MS) break;
    try {
      const text = await callDeepSeek(prompt, Math.min(REQUEST_TIMEOUT_MS, remaining));
      if (!text.trim()) {
        throw new AppError(502, 'AI_EMPTY_RESPONSE', 'AI returned an empty response.');
      }
      // Parse inside the retry loop: even in JSON mode the model
      // occasionally returns malformed output, and a fresh completion
      // almost always parses — so a parse failure is retryable, not a
      // user-facing 502.
      try {
        return parseModelJson(text);
      } catch (parseErr) {
        logger.warn(
          { textPreview: text.slice(0, 500) },
          'Failed to parse estimate-gen JSON — retrying',
        );
        throw new AppError(
          502,
          'AI_UNPARSEABLE',
          parseErr instanceof Error ? parseErr.message : 'AI returned unparseable JSON.',
        );
      }
    } catch (err) {
      lastErr = err;

      // Don't retry on non-retryable errors (bad auth, validation).
      if (
        err instanceof ProviderRejectedError ||
        (err instanceof AppError && !isRetryableStatus(err.statusCode))
      ) {
        throw err;
      }

      const isLastAttempt = attempt === MAX_ATTEMPTS - 1;
      if (isLastAttempt) {
        break;
      }

      const delay = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
      logger.warn(
        { attempt: attempt + 1, delayMs: delay, err: errorSummary(err) },
        'DeepSeek call failed — retrying',
      );
      await sleep(delay);
    }
  }

  // All attempts failed — surface a retryable error the client can show.
  logger.error({ err: lastErr }, 'DeepSeek call failed after all retries');
  throw new AppError(
    503,
    'AI_TEMPORARILY_UNAVAILABLE',
    'AI estimating is temporarily unavailable. Please try again in a moment, or start a blank estimate.',
    undefined,
    true, // retryable
  );
}

async function callDeepSeek(
  systemPrompt: string,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(DEEPSEEK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: 'Produce the estimate JSON now. Output the JSON object only.' },
        ],
        // 0.3 keeps line-item variety without letting the model invent novel
        // pricing scales — the tier-bounds clamp catches drift, but a lower
        // temperature reduces how often we have to clamp in the first place.
        temperature: 0.3,
        response_format: { type: 'json_object' },
        max_tokens: 8192,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      // Never forward the provider's status: a DeepSeek 401 (bad key) sent
      // to iOS as our own 401 makes the app treat it as an expired session
      // and sign the user out. Provider details stay in the server log.
      logger.warn(
        { status: response.status, body: body.slice(0, 500) },
        'DeepSeek returned an error response',
      );
      if (isRetryableStatus(response.status)) {
        throw new AppError(502, 'AI_PROVIDER_UNAVAILABLE', `DeepSeek returned HTTP ${response.status}`);
      }
      throw new ProviderRejectedError(response.status);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    };
    const choice = payload.choices?.[0];
    const content = choice?.message?.content ?? '';

    // A truncated completion is never salvageable as JSON — surface as a
    // retryable error so the outer retry can pick a lighter-weight pass.
    if (choice?.finish_reason === 'length') {
      throw new AppError(
        502,
        'AI_TRUNCATED',
        'AI response was truncated before completion.',
      );
    }

    return content;
  } catch (err: unknown) {
    if (err instanceof AppError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError(504, 'AI_TIMEOUT', 'AI request timed out.');
    }
    throw new AppError(
      502,
      'AI_TRANSPORT_ERROR',
      err instanceof Error ? err.message : 'Network error calling DeepSeek',
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * DeepSeek refused the request for a reason retrying won't fix (bad or
 * revoked key, exhausted balance, rejected payload). Surfaced as 503 so the
 * client shows "AI unavailable" instead of acting on the provider's status.
 */
class ProviderRejectedError extends AppError {
  constructor(providerStatus: number) {
    super(
      503,
      'AI_PROVIDER_REJECTED',
      'AI estimating is unavailable right now. Start a blank estimate, or try again later.',
    );
    this.providerStatus = providerStatus;
  }
  providerStatus: number;
}

function isRetryableStatus(status: number): boolean {
  // 502 covers our own AI_TRUNCATED / AI_TRANSPORT_ERROR — both are worth
  // another try. Everything ≥500 is retryable, plus the standard 408/429.
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorSummary(err: unknown): string {
  if (err instanceof AppError) return `${err.statusCode} ${err.code}: ${err.message}`;
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

// ---------------------------------------------------------------------------
// Output normalization
// ---------------------------------------------------------------------------

function normalizeGenerated(raw: unknown, context: EstimateGenContext): GeneratedEstimate {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const lineItemsRaw = Array.isArray(obj.lineItems) ? obj.lineItems : [];
  const tier = normalizeTier(context.qualityTier);

  const clampLog: Array<{
    category: LineItemCategory;
    name: string;
    inferredBoundsCategory: string | null;
    original: number;
    clamped: number;
    reason: string;
  }> = [];

  const laborMarkupPercent = resolveLaborMarkupPercent(context.laborMarkupPercent);

  const lineItems: EstimateGenLineItem[] = lineItemsRaw.map((li) => {
    const item = (li ?? {}) as Record<string, unknown>;
    const categoryRaw = typeof item.category === 'string' ? item.category : 'other';
    const category: LineItemCategory = ['materials', 'labor', 'other'].includes(categoryRaw)
      ? (categoryRaw as LineItemCategory)
      : 'other';
    const name = String(item.name ?? 'Untitled line item');
    const unit = String(item.unit ?? 'each');
    const rawUnitCost = Number(item.unitCost) || 0;
    const isLaborLine = category === 'labor' || isHourUnit(unit);

    let finalUnitCost = rawUnitCost;
    let inferredCategory: string | null = null;

    if (isLaborLine) {
      const result = clampLaborRate(rawUnitCost, tier);
      if (result.clamped) {
        clampLog.push({
          category,
          name,
          inferredBoundsCategory: 'labor',
          original: result.originalCost,
          clamped: result.estimatedCost,
          reason: result.reason ?? 'unknown',
        });
      }
      finalUnitCost = result.estimatedCost;
    } else {
      inferredCategory = inferBoundsCategory(name, unit);
      if (inferredCategory) {
        const result = clampMaterialCost(inferredCategory, unit, rawUnitCost, tier);
        if (result.clamped) {
          clampLog.push({
            category,
            name,
            inferredBoundsCategory: inferredCategory,
            original: result.originalCost,
            clamped: result.estimatedCost,
            reason: result.reason ?? 'unknown',
          });
        }
        finalUnitCost = result.estimatedCost;
      }
    }

    return {
      category,
      name,
      description: String(item.description ?? ''),
      // Floor labor tasks to the minimum billable window; leave material /
      // other quantities as the model reported them.
      quantity: isLaborLine
        ? floorBillableHours(Number(item.quantity) || 1)
        : Number(item.quantity) || 1,
      unit,
      unitCost: finalUnitCost,
      // Force the contractor's labor margin onto labor lines (the model
      // typically returns 0); materials keep the markup the prompt set.
      markupPercent: isLaborLine
        ? laborMarkupPercent
        : Number(item.markupPercent) || 0,
      taxRate: clampTaxFraction(Number(item.taxRate)),
    };
  });

  if (clampLog.length > 0) {
    logger.info(
      { tier, clamped: clampLog },
      'Estimate line items clamped to tier bounds',
    );
  }

  // Labor-to-materials floor: same safety net as the auto-estimate path. If
  // assembled labor is disproportionately small for this trade and tier, add a
  // single top-up line so the bid isn't material-only with token labor.
  const preTax = (li: EstimateGenLineItem) =>
    li.quantity * li.unitCost * (1 + li.markupPercent / 100);
  const materialsPreTax = lineItems
    .filter((li) => li.category === 'materials')
    .reduce((sum, li) => sum + preTax(li), 0);
  const laborPreTax = lineItems
    .filter((li) => li.category === 'labor')
    .reduce((sum, li) => sum + preTax(li), 0);
  const floor = computeLaborFloor({
    projectType: context.projectType,
    tier,
    materialsPreTax,
    laborPreTax,
  });
  if (floor.needed) {
    lineItems.push({
      category: 'labor',
      name: 'Additional skilled labor & installation',
      description: 'Installation, fitting, and finish labor proportionate to the scope.',
      quantity: roundUpBillableHours(floor.impliedHours),
      unit: 'hour',
      unitCost: floor.ratePerHour,
      markupPercent: 0,
      taxRate: 0,
    });
    logger.info(
      {
        projectType: context.projectType,
        tier,
        materialsPreTax: Math.round(materialsPreTax),
        laborPreTax: Math.round(laborPreTax),
        targetLabor: Math.round(floor.targetLabor),
      },
      'Labor below floor — added top-up line (estimate-gen)',
    );
  }

  return {
    title: String(obj.title ?? context.projectTitle),
    overview: String(obj.overview ?? ''),
    lineItems,
    assumptions: String(obj.assumptions ?? ''),
    exclusions: String(obj.exclusions ?? ''),
    terms: String(obj.terms ?? ''),
    contingencyPercent: Number(obj.contingencyPercent) || (context.pricingProfile?.contingencyPercent ?? 10),
    validDays: Number(obj.validDays) || 30,
  };
}

/**
 * Estimate-gen line items only carry a coarse `materials | labor | other`
 * category, but the tier-bounds table is keyed by trade-specific categories
 * like `cabinets`, `countertops`, `paint`. This best-effort lookup keys off
 * the line item name + unit so labor and material clamping can still apply.
 * Returns null when the line is too generic to classify confidently.
 */
function inferBoundsCategory(name: string, unit: string): string | null {
  const n = name.toLowerCase();
  const u = unit.toLowerCase();

  if (/(cabinet|cab\s|drawer base|wall cab|vanity)/i.test(n)) {
    if (/vanity/.test(n)) return 'vanity';
    return 'cabinets';
  }
  if (/(countertop|quartz|granite|butcher|laminate top|solid surface)/.test(n)) {
    return 'countertops';
  }
  if (/(backsplash|subway|porcelain|ceramic tile|mosaic|wall tile|floor tile)/.test(n)) {
    return 'tile';
  }
  if (/(lvp|luxury vinyl|engineered hardwood|hardwood floor|laminate floor|carpet)/.test(n)) {
    return 'flooring';
  }
  if (/(refrigerator|range hood|dishwasher|microwave|oven|cooktop|appliance)/.test(n)) {
    return 'appliances';
  }
  if (/(faucet|sink|toilet|shower head|valve|disposer|water heater)/.test(n)) {
    return 'plumbing';
  }
  if (/(sconce|pendant|chandelier|fixture|recessed|under.cabinet light)/.test(n)) {
    return 'lighting';
  }
  if (/(outlet|switch|breaker|panel|gfci|wire run)/.test(n)) {
    return 'electrical';
  }
  if (/(pull|knob|hinge|cabinet hardware|drawer slide)/.test(n)) {
    return 'hardware';
  }
  if (/(paint|primer|stain|sealer)/.test(n) || u === 'gallon' || u === 'gal') {
    return 'paint';
  }
  if (/(drywall|sheetrock|gypsum|mud|joint compound)/.test(n)) {
    return 'drywall';
  }
  if (/(baseboard|crown|casing|shoe mold|trim)/.test(n)) {
    return 'trim';
  }
  if (/(shower glass|frameless|enclosure)/.test(n)) {
    return 'glass';
  }
  if (/shingle/.test(n)) return 'shingles';
  if (/underlayment/.test(n)) return 'underlayment';
  if (/(flashing|drip edge)/.test(n)) return 'flashing';
  if (/(ridge vent|soffit vent|attic fan|ventilation)/.test(n)) return 'ventilation';
  if (/(siding|hardie|cedar shake|vinyl plank siding)/.test(n)) return 'siding';
  if (/(fertilizer|pre.emergent|herbicide|granular)/.test(n)) return 'fertilizer';
  if (/(seed|overseed)/.test(n)) return 'seed';
  if (/(fuel|gasoline|diesel)/.test(n)) return 'fuel';
  if (/(dumpster|disposal|debris|haul.away|permit)/.test(n)) return 'disposal';
  if (/(screw|nail|fastener|anchor|caulk|tape|adhesive)/.test(n)) return 'fasteners';

  // ─── Pool & outdoor-living ──────────────────────────────────────────
  // Order matters: more specific patterns first so a "swim-up bar"
  // doesn't get pulled into the generic "bar" branch, and a "pool
  // decking" line doesn't fall into wood "decking".
  if (/(swim.?up.?bar|pool.?bar|wet.?bar)/.test(n)) return 'swim_up_bar';
  if (/(outdoor.?kitchen|grill.?island|outdoor.?grill|bbq.?island)/.test(n)) {
    return 'outdoor_kitchen';
  }
  if (/(pool.?(equip|pump|filter|heater|cleaner|automation|salt|chlorinator))/.test(n)) {
    return 'pool_equipment';
  }
  if (/(pool.?(deck|coping|surround))|tanning.?ledge|pool.?apron/.test(n)) {
    return 'pool_decking';
  }
  if (/(pool.?(shell|liner|gunite|fiberglass|finish|plaster|tile|interior))|in.?ground.?pool|swimming.?pool/.test(n)) {
    return 'pool_shell';
  }
  if (/(deck.?board|deck.?planks?|deck.?frame|composite.?deck|wood.?deck|trex|timbertech|azek|ip[eé])/.test(n)) {
    return 'decking';
  }
  if (/(railing|baluster|rail.?post|cable.?rail|guard.?rail)/.test(n)) return 'railing';
  if (/(paver|paving.?stone|cobble|belgard|techo|unilock|travertine.?paver|bluestone)/.test(n)) {
    return 'pavers';
  }
  if (/(concrete.?(slab|flat|pour|pad|footing)|gunite|shotcrete|stamped.?concrete)/.test(n)) {
    return 'concrete';
  }
  if (/(excavat|dig|grading|trench|backfill|dirt.?haul)/.test(n)) return 'excavation';
  if (/(gravel|crushed.?stone|aggregate|57.?stone|pea.?stone|river.?rock|base.?rock)/.test(n)) {
    return 'aggregate';
  }
  if (/(fence.?(panel|section|post|run)|fencing|privacy.?fence|chain.?link)/.test(n)) {
    return 'fencing';
  }
  if (/(\bsod\b|turf.?roll|grass.?roll|zoysia|bermuda.?sod|kentucky.?bluegrass)/.test(n)) {
    return 'sod';
  }
  if (/(\bmulch\b|wood.?chip|bark.?nugget|cypress.?mulch)/.test(n)) return 'mulch';
  if (/(plant|tree|shrub|perennial|annual|sapling|hedge|bush|specimen)/.test(n)) {
    return 'plants';
  }

  return null;
}

function isHourUnit(unit: string): boolean {
  const u = unit.toLowerCase().replace(/[\s_]+/g, '');
  return u === 'hr' || u === 'hour' || u === 'hours' || u === 'manhour' || u === 'manhr';
}

function normalizeTier(tier: string): QualityTier {
  const upper = (tier ?? '').toUpperCase();
  if (upper === 'LUXURY' || upper === 'PREMIUM') return upper;
  return 'STANDARD';
}

/**
 * DeepSeek occasionally hands back `taxRate: 8.25` despite the fraction-form
 * instruction in the prompt. Normalize to a fraction in [0, 1] so the caller
 * stores the canonical representation.
 */
function clampTaxFraction(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  // If the model wrote 8.25 meaning "8.25%", divide by 100. Anything above 1
  // is nonsense as a fraction, so fold it into the fractional range.
  return value > 1 ? value / 100 : value;
}
