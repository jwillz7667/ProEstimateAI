import { env } from '../config/env';
import { logger } from '../config/logger';
import { AppError } from './errors';
import { deviceSuggestions, type DeviceDraft } from './device-draft';
import { chatOptions, firstChoice, isRetryableStatus } from './deepseek';
import { parseModelJson } from './llm-json';
import {
  clampLaborRate,
  clampMaterialCost,
  inferBoundsCategory,
  normalizeTier,
} from './prompts/tier-bounds';
import {
  computeLaborFloor,
  floorBillableHours,
  resolveLaborMarkupPercent,
  roundUpBillableHours,
} from './labor-pricing';
import type { QualityTier } from './prompts/types';

// DeepSeek is OpenAI-compatible; the model (env.DEEPSEEK_MODEL) supports
// JSON-mode output. No SDK needed — the request shape is a standard chat
// completion over HTTPS, so we use native fetch to keep the dep surface small.
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';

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
  rateType?: string;
  minimumHours?: number;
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

  const systemPrompt = `You are a senior construction estimator. You are preparing a client-ready estimate for a prospective customer. The document will be presented as if written by a seasoned human professional — tone should be confident, warm, direct, and specific. Absolutely no emojis, no exclamation marks, no sales fluff, no industry jargon the homeowner wouldn't immediately understand.

PRICING DEFAULTS:
- Default markup: ${markupPct}%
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
      } catch {
        logger.warn(
          { responseLength: text.length },
          'Failed to parse estimate-gen JSON — retrying',
        );
        throw new AppError(
          502,
          'AI_UNPARSEABLE',
          'AI returned unparseable JSON.',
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
        ...chatOptions(0.3),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: 'Produce the estimate JSON now. Output the JSON object only.' },
        ],
        response_format: { type: 'json_object' },
        max_tokens: 8192,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      // Never forward the provider's status: a DeepSeek 401 (bad key) sent
      // to iOS as our own 401 makes the app treat it as an expired session
      // and sign the user out. Record only the HTTP status.
      logger.warn(
        { provider: 'deepseek', status: response.status },
        'DeepSeek returned an error response',
      );
      if (isRetryableStatus(response.status)) {
        throw new AppError(502, 'AI_PROVIDER_UNAVAILABLE', `DeepSeek returned HTTP ${response.status}`);
      }
      throw new ProviderRejectedError(response.status);
    }

    const choice = firstChoice('estimate', await response.json());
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

  applyLaborFloor(lineItems, context, tier);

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

function applyLaborFloor(lineItems: EstimateGenLineItem[], context: EstimateGenContext, tier: QualityTier) {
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
}

function priceKey(value: string) {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

/** A device suggests scope, never a bill. Keep the contractor's selections,
 * hourly rules, tax settings and margins authoritative. */
export function estimateFromDeviceDraft(context: EstimateGenContext, draft: DeviceDraft): GeneratedEstimate {
  const tier = normalizeTier(context.qualityTier);
  const { materials, labor } = deviceSuggestions(draft, tier);
  const selected = new Set(context.selectedMaterials.map(item => priceKey(item.name)));
  const markup = context.pricingProfile?.defaultMarkupPercent ?? context.defaultMarkupPercent ?? 20;
  const lineItems: EstimateGenLineItem[] = [
    ...context.selectedMaterials,
    ...materials.filter(item => !selected.has(priceKey(item.name))),
  ].map(item => ({
    category: 'materials', name: item.name, description: '', quantity: item.quantity,
    unit: item.unit, unitCost: item.estimatedCost, markupPercent: markup,
    taxRate: context.defaultTaxRate ?? 0,
  }));

  // Never substitute a flat or per-unit rule for an hourly rate. Match the
  // most specific task category first, then the project trade or general labor.
  const rates = (context.pricingProfile?.laborRates ?? [])
    .filter(rule => (rule.rateType ?? 'hourly') === 'hourly' && rule.ratePerHour > 0)
    .map(rule => ({ ...rule, key: priceKey(rule.category) }))
    .filter(rule => rule.key)
    .sort((a, b) => b.key.length - a.key.length);
  const fallbackRate = rates.find(rule => rule.key === priceKey(context.projectType))
    ?? rates.find(rule => rule.key === 'general labor' || rule.key === 'general');
  const laborMarkup = resolveLaborMarkupPercent(context.laborMarkupPercent);
  for (const task of labor) {
    const taskName = ` ${priceKey(task.taskName)} `;
    const rule = rates.find(rate => taskName.includes(` ${rate.key} `)) ?? fallbackRate;
    lineItems.push({
      category: 'labor', name: task.taskName, description: '', unit: 'hour',
      quantity: Math.max(task.hoursEstimate, rule?.minimumHours ?? 0),
      unitCost: rule?.ratePerHour ?? task.ratePerHour,
      markupPercent: laborMarkup, taxRate: 0,
    });
  }
  applyLaborFloor(lineItems, context, tier);
  return {
    title: context.projectTitle,
    overview: draft.overview,
    lineItems,
    assumptions: draft.assumptions,
    exclusions: draft.exclusions,
    terms: '',
    contingencyPercent: context.pricingProfile?.contingencyPercent ?? 10,
    validDays: 30,
  };
}

function isHourUnit(unit: string): boolean {
  const u = unit.toLowerCase().replace(/[\s_]+/g, '');
  return u === 'hr' || u === 'hour' || u === 'hours' || u === 'manhour' || u === 'manhr';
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
