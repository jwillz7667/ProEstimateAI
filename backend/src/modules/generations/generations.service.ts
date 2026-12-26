import { Prisma } from "@prisma/client";
import { prisma } from "../../config/database";
import { logger } from "../../config/logger";
import { ConflictError, NotFoundError } from "../../lib/errors";
import {
  generatePreviewImage,
  getSystemPrompt,
  ImageGenContext,
  MaterialSpec,
  ReferencePhoto,
} from "../../lib/image-gen";
import {
  generateMaterialSuggestions,
  generateLaborEstimates,
  MaterialGenContext,
} from "../../lib/material-gen";
import { sendGenerationReady } from "../../lib/apns";
import { readProjectQualityTier } from "../../lib/project-quality-tier";
import { recordUsage } from "../../lib/usage-limits";
import { gateAIAction } from "../commerce/entitlement-gate";
import { invalidateCache, CacheKeys } from '../../config/redis';
import { failGenerationAndRefund, linkGenerationReservation } from '../../lib/generation-usage';
import { env } from "../../config/env";
import { deviceSuggestions, type DeviceDraft } from "../../lib/device-draft";
import { CreateGenerationInput } from "./generations.validators";
import * as estimatesService from "../estimates/estimates.service";
import * as estimateLineItemsService from "../estimate-line-items/estimate-line-items.service";
import { CreateEstimateLineItemInput } from "../estimate-line-items/estimate-line-items.validators";
import { LABOR_RATE_BOUNDS } from "../../lib/prompts/tier-bounds";
import {
  computeLaborFloor,
  floorBillableHours,
  resolveLaborMarkupPercent,
  roundUpBillableHours,
} from "../../lib/labor-pricing";

type DeviceNotes = Pick<DeviceDraft, "overview" | "assumptions" | "exclusions">;
type LocalSuggestions = ReturnType<typeof deviceSuggestions> & { notes: DeviceNotes };

type RecordTier = "STANDARD" | "PREMIUM" | "LUXURY";

/**
 * Verifies that a project exists and belongs to the given company.
 * Returns the full project for context building.
 */
async function verifyProjectOwnership(projectId: string, companyId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, companyId },
    // Defensive select: only read fields needed for prompt/context building,
    // omitting `qualityTier` to avoid enum decode crashes when DB/client are
    // out of sync in some deployments.
    select: {
      projectType: true,
      title: true,
      description: true,
      squareFootage: true,
      dimensions: true,
      lawnAreaSqFt: true,
      roofAreaSqFt: true,
      isRecurring: true,
      recurrenceFrequency: true,
      visitsPerMonth: true,
      contractMonths: true,
      // qualityTier intentionally omitted; treated as Auto (null) downstream.
    },
  });

  if (!project) {
    throw new NotFoundError("Project", projectId);
  }

  return { ...project, qualityTier: await readProjectQualityTier(projectId, companyId) };
}

/**
 * Default visits-per-month for each recurrence cadence when the contractor
 * hasn't explicitly overridden it. The lawn-care prompt module reads this
 * via `PromptContext.visitsPerMonth` so per-visit consumables are quoted
 * against an honest visit count.
 */
function defaultVisitsPerMonth(
  frequency: string | null | undefined,
): number | null {
  switch (frequency) {
    case "weekly":
      return 4;
    case "biweekly":
      return 2;
    case "monthly":
      return 1;
    case "quarterly":
      return 1 / 3;
    case "seasonal":
      // Seasonal cleanups: spring + fall + maybe a midseason → ~1/mo
      // averaged over the contract.
      return 1;
    default:
      return null;
  }
}

/**
 * Maps the Prisma `RecurrenceFrequency` text column onto the strict
 * `RecurrenceFrequency` union the prompt library expects. Returns null
 * when the value isn't recognized so the type stays narrow downstream.
 */
function mapRecurrenceFrequency(
  raw: string | null | undefined,
): "WEEKLY" | "BIWEEKLY" | "MONTHLY" | "QUARTERLY" | "SEASONAL" | null {
  switch (raw) {
    case "weekly":
      return "WEEKLY";
    case "biweekly":
      return "BIWEEKLY";
    case "monthly":
      return "MONTHLY";
    case "quarterly":
      return "QUARTERLY";
    case "seasonal":
      return "SEASONAL";
    default:
      return null;
  }
}

/**
 * Build image generation context from the project data. Surfaces the
 * property measurements, recurrence terms, and (optional) company ZIP so
 * per-type prompt modules can ground their estimates against measured
 * area, real visit counts, and the contractor's local supply chain.
 */
function buildImageContext(
  project: {
    projectType: string;
    qualityTier?: string | null;
    title: string;
    description: string | null;
    squareFootage: unknown;
    dimensions: string | null;
    lawnAreaSqFt?: unknown;
    roofAreaSqFt?: unknown;
    isRecurring?: boolean;
    recurrenceFrequency?: string | null;
    visitsPerMonth?: unknown;
    contractMonths?: number | null;
  },
  companyZip?: string | null,
): ImageGenContext {
  const lawn = project.lawnAreaSqFt ? Number(project.lawnAreaSqFt) : null;
  const roof = project.roofAreaSqFt ? Number(project.roofAreaSqFt) : null;
  const explicitVisits = project.visitsPerMonth
    ? Number(project.visitsPerMonth)
    : null;
  const visits =
    explicitVisits ??
    (project.isRecurring
      ? defaultVisitsPerMonth(project.recurrenceFrequency ?? null)
      : null);

  return {
    projectType: project.projectType,
    // When the contractor leaves the tier on "Auto" we default to STANDARD
    // for prompt language and clamping. The resolved tier is snapshotted on
    // the AIGeneration record so audit trails show what was actually used.
    qualityTier: project.qualityTier ?? "STANDARD",
    projectTitle: project.title,
    projectDescription: project.description ?? undefined,
    squareFootage: project.squareFootage
      ? String(project.squareFootage)
      : undefined,
    dimensions: project.dimensions ?? undefined,
    lawnAreaSqFt: Number.isFinite(lawn) ? lawn : null,
    roofAreaSqFt: Number.isFinite(roof) ? roof : null,
    zip: companyZip ?? null,
    isRecurring: project.isRecurring ?? false,
    recurrenceFrequency: mapRecurrenceFrequency(
      project.recurrenceFrequency ?? null,
    ),
    visitsPerMonth: visits,
    contractMonths: project.contractMonths ?? null,
  };
}

/**
 * Convert input materials array to MaterialSpec for prompt injection.
 */
function toMaterialSpecs(
  materials?: Array<{
    name: string;
    category?: string;
    quantity?: number;
    unit?: string;
  }>,
): MaterialSpec[] | undefined {
  if (!materials || materials.length === 0) return undefined;
  return materials.map((m) => ({
    name: m.name,
    category: m.category,
    quantity: m.quantity,
    unit: m.unit,
  }));
}

/**
 * Keep provider work outside the reservation transaction. A generation
 * can be claimed by one worker only, including when clients repeat a POST.
 */
async function processGeneration(
  generationId: string,
  prompt: string,
  context: ImageGenContext,
  projectId: string,
  companyId: string,
  userId: string,
  shouldGenerateImage: boolean,
  imageOnly: boolean,
  local?: LocalSuggestions,
) {
  try {
    // Mark as PROCESSING
    const started = await prisma.aIGeneration.updateMany({
      where: { id: generationId, status: 'QUEUED' },
      data: { status: "PROCESSING" },
    });
    if (started.count !== 1) return;

    // Without a preview the suggestions ARE the output. Wait for durable
    // results before notification, and refund a job with no useful output.
    if (!shouldGenerateImage) {
      const saved = await generateAndStoreMaterials(
        generationId, projectId, companyId, userId, prompt, context, local,
      );
      if (!saved) {
        await failGenerationAndRefund(generationId, 'No estimate suggestions were available. Please try again.');
        return;
      }
      const completed = await prisma.aIGeneration.updateMany({
        where: { id: generationId, status: 'PROCESSING' },
        data: { status: "COMPLETED" },
      });
      if (completed.count !== 1) return;

      logger.info(
        { generationId },
        "Generation completed (text-only — image generation skipped)",
      );

      sendGenerationReady(userId, {
        hasPreview: false,
        generationId,
        projectId,
        projectTitle: context.projectTitle,
      }).catch((err) =>
        logger.warn(
          { err, generationId },
          "APNs send failed for text-only generation (non-critical)",
        ),
      );

      return;
    }

    if (!env.FAL_KEY) {
      logger.warn(
        { generationId },
        "No image generation provider configured — marking generation as failed",
      );
      await failGenerationAndRefund(generationId, 'Image generation service is not configured. Contact support.');
      return;
    }

    // Fetch the project's uploaded reference photo (most recent ORIGINAL asset with stored image data)
    let referencePhoto: ReferencePhoto | undefined;
    const originalAsset = await prisma.asset.findFirst({
      where: { projectId, assetType: "ORIGINAL", imageData: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { id: true, imageData: true, imageMimeType: true },
    });

    if (originalAsset?.imageData && originalAsset?.imageMimeType) {
      referencePhoto = {
        base64Data: originalAsset.imageData,
        mimeType: originalAsset.imageMimeType,
      };
      logger.info(
        { generationId, projectId, assetId: originalAsset.id },
        "Found reference photo for generation",
      );
    } else {
      logger.info(
        { generationId, projectId },
        "No reference photo found — generating without input image",
      );
    }

    // Only the explicit preview path reads a photo or contacts FLUX.
    const result = await generatePreviewImage(
      prompt,
      context,
      referencePhoto,
    );

    if (!result) {
      await failGenerationAndRefund(generationId, 'Image generation returned no result. Please try again.');
      return;
    }

    // Store the image data and mark as COMPLETED
    const previewUrl = `${env.API_BASE_URL}/v1/generations/${generationId}/preview`;
    // Carousel thumbs hit the resize variant — sharp downscales to 240px
    // wide and the response is cached separately by `?w=240`. Avoids
    // pulling the full multi-MB preview for every tile in the picker.
    const thumbnailUrl = `${previewUrl}?w=240`;

    const completed = await prisma.aIGeneration.updateMany({
      where: { id: generationId, status: 'PROCESSING' },
      data: {
        status: "COMPLETED",
        imageData: result.base64Data,
        imageMimeType: result.mimeType,
        previewUrl,
        thumbnailUrl,
        generationDurationMs: result.durationMs,
      },
    });
    if (completed.count !== 1) return;

    logger.info(
      { generationId, durationMs: result.durationMs },
      "Generation completed successfully",
    );

    // Push notification to user's registered devices. Best-effort —
    // failures are swallowed inside the lib because the in-app polling
    // path is the canonical delivery channel; APNs is the path that
    // catches the user when the app is backgrounded or killed.
    sendGenerationReady(userId, {
      hasPreview: true,
      generationId,
      projectId,
      projectTitle: context.projectTitle,
    }).catch((err) =>
      logger.warn(
        { err, generationId },
        "APNs send failed for completed generation (non-critical)",
      ),
    );

    // A separate preview action must never spend text credits or rewrite
    // a contractor's existing selections and estimate.
    if (imageOnly) return;
    // A wizard preview also requests an estimate.
    generateAndStoreMaterials(
      generationId,
      projectId,
      companyId,
      userId,
      prompt,
      context,
      local,
    ).catch((err) => {
      logger.error(
        { err, generationId },
        "Material suggestion generation failed (non-critical)",
      );
    });
  } catch (err) {
    logger.error({ err, generationId }, "Generation processing failed");
    try {
      await failGenerationAndRefund(generationId, shouldGenerateImage
        ? 'An unexpected error occurred during image generation.'
        : 'An unexpected error occurred during estimate generation.');
    } catch (updateErr) {
      logger.error(
        { updateErr, generationId },
        "Failed to update generation status to FAILED",
      );
    }
  }
}

/**
 * Accept a validated local draft or fall back to DeepSeek for materials
 * and labor. Neither route passes a photo to a text model.
 * Finally, auto-creates an estimate with the generated materials as line items.
 */
async function generateAndStoreMaterials(
  generationId: string,
  projectId: string,
  companyId: string,
  userId: string,
  prompt: string,
  context: ImageGenContext,
  local?: LocalSuggestions,
) {
  const matContext: MaterialGenContext = {
    projectType: context.projectType,
    qualityTier: context.qualityTier,
    squareFootage: context.squareFootage,
    dimensions: context.dimensions,
    projectTitle: context.projectTitle,
    projectDescription: context.projectDescription,
    lawnAreaSqFt: context.lawnAreaSqFt,
    roofAreaSqFt: context.roofAreaSqFt,
    zip: context.zip,
    isRecurring: context.isRecurring,
    recurrenceFrequency: context.recurrenceFrequency,
    visitsPerMonth: context.visitsPerMonth,
    contractMonths: context.contractMonths,
  };

  const [materials, laborEstimates] = local
    ? [local.materials, local.labor] as const
    : await Promise.all([
        generateMaterialSuggestions(prompt, matContext),
        generateLaborEstimates(matContext),
      ]);

  if (materials.length === 0 && laborEstimates.length === 0) {
    logger.warn({ generationId }, "No materials or labor estimates generated");
    return false;
  }

  const tierForRecords = (matContext.qualityTier?.toUpperCase() ??
    "STANDARD") as RecordTier;

  // Store material suggestions
  const materialRecords = materials.map((m) => ({
    generationId,
    projectId,
    name: m.name,
    category: m.category,
    estimatedCost: m.estimatedCost,
    unit: m.unit,
    quantity: m.quantity,
    qualityTier: tierForRecords,
    supplierName: m.supplierName ?? null,
    supplierSearchQuery: m.supplierSearchQuery ?? null,
    isSelected: true, // Default all to selected
    sortOrder: m.sortOrder,
  }));

  // Store labor as material suggestions with category "Labor"
  const laborRecords = laborEstimates.map((l, i) => ({
    generationId,
    projectId,
    name: l.taskName,
    category: `Labor - ${l.category}`,
    estimatedCost: l.ratePerHour,
    unit: "hour",
    quantity: l.hoursEstimate,
    qualityTier: tierForRecords,
    supplierName: null,
    supplierSearchQuery: null,
    isSelected: true,
    sortOrder: materials.length + i,
  }));

  const allRecords = [...materialRecords, ...laborRecords];

  // A new generation's suggestions replace the previous selection; otherwise
  // every regeneration stacks another full set into the AI estimate.
  await prisma.$transaction([
    prisma.materialSuggestion.updateMany({
      where: { projectId, generationId: { not: generationId }, isSelected: true },
      data: { isSelected: false },
    }),
    prisma.materialSuggestion.createMany({ data: allRecords }),
  ]);

  logger.info(
    {
      generationId,
      materialCount: materialRecords.length,
      laborCount: laborRecords.length,
    },
    "Material suggestions and labor estimates stored",
  );

  // Fetch the IDs of the just-created material suggestions (materials only, not labor records)
  // for linking to estimate line items via sourceMaterialSuggestionId
  const storedMaterials = await prisma.materialSuggestion.findMany({
    where: { generationId, projectId },
    select: { id: true },
    orderBy: { sortOrder: "asc" },
  });

  // Auto-create estimate with materials as line items
  try {
    await autoCreateEstimate(
      projectId,
      companyId,
      userId,
      storedMaterials.map((m) => m.id),
      context.projectType,
      tierForRecords,
      local?.notes,
    );
  } catch (err) {
    logger.error(
      { err, generationId, projectId },
      "Auto-estimate creation failed (non-critical)",
    );
  }
  // Material suggestions remain available for review even if assembling
  // the separate editable estimate failed.
  return true;
}

/**
 * Default labor hours and hourly rates by project type, used for auto-estimate creation.
 */
/** Title the auto-estimate is created with; also how a reusable AI draft is recognized. */
const AUTO_ESTIMATE_TITLE = "AI-Generated Estimate";

const DEFAULT_LABOR_BY_PROJECT_TYPE: Record<
  string,
  { hours: number; rate: number }
> = {
  KITCHEN: { hours: 32, rate: 50 },
  BATHROOM: { hours: 20, rate: 45 },
  FLOORING: { hours: 12, rate: 40 },
  ROOFING: { hours: 20, rate: 45 },
  PAINTING: { hours: 10, rate: 35 },
  SIDING: { hours: 18, rate: 42 },
  ROOM_REMODEL: { hours: 24, rate: 45 },
  EXTERIOR: { hours: 16, rate: 40 },
  // OUTDOOR_LIVING (deck / patio / pergola builds) and GARAGE (build-out) are
  // multi-day remodels. Without explicit entries they fell through to the
  // CUSTOM fallback ($756), which badly under-bids a structural outdoor build.
  // These conservative defaults only fire when the AI returns no labor rows.
  OUTDOOR_LIVING: { hours: 40, rate: 50 },
  GARAGE: { hours: 28, rate: 45 },
  // LANDSCAPING is a one-time install; a typical small front-yard refresh
  // (planting + mulch + edging) lands in the 20-30 hr crew range.
  LANDSCAPING: { hours: 24, rate: 45 },
  // LAWN_CARE is a recurring contract; the per-visit fallback assumes a
  // small commercial / HOA route stop. Real bids should always come from
  // DeepSeek's per-visit labor estimate, but the fallback keeps the
  // auto-estimate path resilient.
  LAWN_CARE: { hours: 3, rate: 40 },
  // Home-service trades are short service calls billed at a tradesperson
  // rate, not multi-day remodels. These fallbacks only matter when DeepSeek
  // returns no labor; the real per-visit estimate should always win.
  PLUMBING: { hours: 2, rate: 95 },
  ELECTRICAL: { hours: 2, rate: 95 },
  HVAC: { hours: 3, rate: 90 },
  APPLIANCE_REPAIR: { hours: 1.5, rate: 85 },
  HANDYMAN: { hours: 3, rate: 65 },
  PEST_CONTROL: { hours: 1, rate: 70 },
  HOUSE_CLEANING: { hours: 3, rate: 45 },
  JUNK_REMOVAL: { hours: 2, rate: 55 },
  PRESSURE_WASHING: { hours: 3, rate: 55 },
  GUTTER_SERVICES: { hours: 2.5, rate: 55 },
  FENCING: { hours: 16, rate: 50 },
  GARAGE_DOOR: { hours: 2, rate: 80 },
  WINDOW_CLEANING: { hours: 2.5, rate: 45 },
  CUSTOM: { hours: 18, rate: 42 },
};

/**
 * After materials are generated and stored, automatically create (or update) an estimate
 * with all MaterialSuggestion records as line items plus a default labor line item.
 *
 * If an estimate already exists for this project, its line items are deleted and repopulated
 * so that re-generation updates the estimate rather than creating duplicates.
 */
/** Exported for integration tests; called after material suggestions are stored. */
export async function autoCreateEstimate(
  projectId: string,
  companyId: string,
  userId: string,
  materialSuggestionIds: string[],
  projectType: string,
  tier: RecordTier,
  notes?: DeviceNotes,
) {
  // Fetch the stored material suggestions + company tax/markup settings in
  // parallel. Tax was previously hardcoded to 8.25%, which both ignored the
  // contractor's saved default and over-charged for tax-free materials in
  // states like OR, MT, NH, DE, AK. Reading defaultTaxRate keeps the
  // auto-estimate consistent with what the estimate editor and the secondary
  // AI-estimate path use; laborMarkupPercent drives the contractor's labor
  // margin on every labor line.
  const [materials, company] = await Promise.all([
    prisma.materialSuggestion.findMany({
      where: { id: { in: materialSuggestionIds } },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.company.findUnique({
      where: { id: companyId },
      select: { defaultTaxRate: true, laborMarkupPercent: true },
    }),
  ]);

  if (materials.length === 0) {
    logger.warn({ projectId }, "No materials to create auto-estimate from");
    return;
  }

  // company.defaultTaxRate is stored as a percentage (e.g., 8.25 for 8.25%);
  // the line-item taxRate column is a fraction (0.0825). Convert here.
  // Fall back to 0 (not 8.25%) so contractors who deliberately leave the
  // setting unset don't have a silent national-average tax injected.
  const companyTaxFraction = company?.defaultTaxRate
    ? Number(company.defaultTaxRate) / 100
    : 0;

  // The contractor's margin on labor. Applied as markup_percent on every labor
  // line so the estimate reflects loaded labor cost, not just the raw rate.
  // Defaults to 25% when the company hasn't set its own.
  const laborMarkupPercent = resolveLaborMarkupPercent(
    company?.laborMarkupPercent,
  );
  // Tier floor rate — used to clamp the fallback labor rate up and to size any
  // labor top-up line so installed skilled labor never bills at unskilled rates.
  const tierFloorRate = LABOR_RATE_BOUNDS[tier].min;

  // Only an untouched-status AI draft may be repopulated. Sent, approved or
  // contractor-authored estimates are never rewritten by a new preview.
  const existingEstimates = await prisma.estimate.findMany({
    where: {
      projectId,
      companyId,
      status: "DRAFT",
      title: AUTO_ESTIMATE_TITLE,
    },
    orderBy: { createdAt: "asc" },
    take: 1,
  });

  let estimateId: string;
  let replaceExisting = false;

  if (existingEstimates.length > 0) {
    // Repopulate: line items are replaced atomically in createBatch below.
    estimateId = existingEstimates[0].id;
    replaceExisting = true;
    logger.info(
      { estimateId, projectId },
      "Repopulating existing AI draft estimate",
    );
  } else {
    // Create a new estimate via the estimates service
    const estimate = await estimatesService.create(companyId, userId, {
      project_id: projectId,
      title: AUTO_ESTIMATE_TITLE,
      notes: notes?.overview,
      assumptions: notes?.assumptions,
      exclusions: notes?.exclusions,
    });
    estimateId = estimate.id;
    logger.info({ estimateId, projectId }, "Created new auto-estimate");
  }

  // Convert MaterialSuggestions to line items. The DeepSeek prompt contract
  // (see materialJsonContract in lib/prompts/shared.ts) guarantees that
  // MaterialSuggestion.estimatedCost is a PER-UNIT price in USD per the
  // sibling unit field. The line-item math is `quantity * unitCost`, so
  // estimatedCost flows directly into unit_cost without conversion.
  // Labor rows (categoryPrefix "Labor") are stored with
  // estimatedCost = ratePerHour and quantity = hoursEstimate; same per-unit
  // shape, so the same direct mapping is correct.
  let hasGeneratedLabor = false;
  const lineItems: CreateEstimateLineItemInput[] = materials.map((m, index) => {
    const isLabor =
      typeof m.category === "string" &&
      m.category.trim().toLowerCase().startsWith("labor");
    if (isLabor) {
      hasGeneratedLabor = true;
      return {
        category: "labor" as const,
        name: m.name,
        // Floor sub-hour tasks to the minimum billable window so a model that
        // returned 0.25 hr doesn't produce a near-zero labor line.
        quantity: floorBillableHours(Number(m.quantity)),
        unit: m.unit || "hour",
        // Keep the per-hour rate at/above the tier floor even if the stored
        // suggestion predates the raised bounds.
        unit_cost: Math.max(Number(m.estimatedCost), tierFloorRate),
        markup_percent: laborMarkupPercent,
        tax_rate: 0,
        sort_order: index,
        source_material_suggestion_id: m.id,
      };
    }
    return {
      category: "materials" as const,
      name: m.name,
      quantity: Number(m.quantity),
      unit: m.unit,
      unit_cost: Number(m.estimatedCost),
      markup_percent: 0,
      tax_rate: companyTaxFraction,
      sort_order: index,
      source_material_suggestion_id: m.id,
    };
  });

  // Defense-in-depth audit log so we can spot LLM regressions (model
  // returning totals despite the contract) before contractors see them.
  // Pure observation — no enforcement — so a future legitimate luxury
  // SKU above this threshold (e.g., a $40K natural-stone slab) still
  // flows through cleanly with a warning attached.
  const PER_UNIT_OUTLIER_THRESHOLD = 5000;
  const outliers = lineItems.filter(
    (li) =>
      li.category === "materials" &&
      li.unit_cost >= PER_UNIT_OUTLIER_THRESHOLD &&
      li.quantity >= 5,
  );
  if (outliers.length > 0) {
    logger.warn(
      {
        projectId,
        estimateId,
        outliers: outliers.map((o) => ({
          name: o.name,
          unit: o.unit,
          quantity: o.quantity,
          unit_cost: o.unit_cost,
          implied_line_total: o.quantity * o.unit_cost,
        })),
      },
      "Potential per-unit price outlier — review prompt output",
    );
  }

  // Only add a default flat labor line if the model did not already provide
  // labor estimates — otherwise the estimate double-counts labor.
  if (!hasGeneratedLabor) {
    const labor =
      DEFAULT_LABOR_BY_PROJECT_TYPE[projectType] ??
      DEFAULT_LABOR_BY_PROJECT_TYPE.CUSTOM;
    lineItems.push({
      category: "labor" as const,
      name: `${projectType
        .replace(/_/g, " ")
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase())} Labor`,
      quantity: floorBillableHours(labor.hours),
      unit: "hour",
      // The default table predates the raised tier floors; clamp up so a
      // fallback never bills below the tier's minimum charge-out rate.
      unit_cost: Math.max(labor.rate, tierFloorRate),
      markup_percent: laborMarkupPercent,
      tax_rate: 0,
      sort_order: materials.length,
    });
  }

  // Safety net for the "$700 in materials / $20 in labor" failure mode: if the
  // assembled labor still falls below the floor for this trade and tier, add a
  // single top-up line so total labor is proportionate to the work. Pre-tax
  // comparison (labor is untaxed); materials markup is 0 in this path so their
  // pre-tax total is quantity × unit_cost.
  const preTax = (li: CreateEstimateLineItemInput) =>
    li.quantity * li.unit_cost * (1 + (li.markup_percent ?? 0) / 100);
  const materialsPreTax = lineItems
    .filter((li) => li.category === "materials")
    .reduce((sum, li) => sum + preTax(li), 0);
  const laborPreTax = lineItems
    .filter((li) => li.category === "labor")
    .reduce((sum, li) => sum + preTax(li), 0);

  const floor = computeLaborFloor({
    projectType,
    tier,
    materialsPreTax,
    laborPreTax,
  });
  if (floor.needed) {
    const hours = roundUpBillableHours(floor.impliedHours);
    lineItems.push({
      category: "labor" as const,
      name: "Additional skilled labor & installation",
      quantity: hours,
      unit: "hour",
      unit_cost: floor.ratePerHour,
      markup_percent: 0,
      tax_rate: 0,
      sort_order: lineItems.length,
    });
    logger.info(
      {
        projectId,
        estimateId,
        tier,
        materialsPreTax: Math.round(materialsPreTax),
        laborPreTax: Math.round(laborPreTax),
        targetLabor: Math.round(floor.targetLabor),
        addedHours: hours,
        rate: floor.ratePerHour,
      },
      "Labor below floor — added top-up line",
    );
  }

  // Batch create all line items and recalculate totals once
  await estimateLineItemsService.createBatch(estimateId, companyId, lineItems, {
    replaceExisting,
  });

  // Update project status to ESTIMATE_CREATED if still in an earlier state
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { status: true },
  });
  if (
    project &&
    ["DRAFT", "PHOTOS_UPLOADED", "GENERATING", "GENERATION_COMPLETE"].includes(
      project.status,
    )
  ) {
    await prisma.project.update({
      where: { id: projectId },
      data: { status: "ESTIMATE_CREATED" },
    });
  }

  logger.info(
    {
      estimateId,
      projectId,
      materialCount: materials.length,
      laborIncluded: true,
    },
    "Auto-estimate created with line items",
  );
}

/**
 * List all AI generations for a project, newest first.
 * Verifies the project belongs to the requesting company.
 */
// Everything the generation DTO needs — deliberately omits `imageData`,
// the multi-MB base64 blob, so status polling and list endpoints never
// drag it out of Postgres. The binary is served by its own endpoint
// (getImageData / getPublicImageData) which selects imageData explicitly.
const GENERATION_DTO_SELECT = {
  id: true,
  projectId: true,
  prompt: true,
  status: true,
  previewUrl: true,
  thumbnailUrl: true,
  imageMimeType: true,
  generationDurationMs: true,
  errorMessage: true,
  createdAt: true,
} satisfies Prisma.AIGenerationSelect;

export async function listByProject(projectId: string, companyId: string) {
  await verifyProjectOwnership(projectId, companyId);

  const generations = await prisma.aIGeneration.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    select: GENERATION_DTO_SELECT,
  });

  return generations;
}

/**
 * Get a single AI generation by ID.
 * Verifies the generation's project belongs to the requesting company.
 */
export async function getById(generationId: string, companyId: string) {
  const generation = await prisma.aIGeneration.findUnique({
    where: { id: generationId },
    select: {
      ...GENERATION_DTO_SELECT,
      project: { select: { companyId: true } },
    },
  });

  if (!generation || generation.project.companyId !== companyId) {
    throw new NotFoundError("Generation", generationId);
  }

  return generation;
}

/**
 * Serve the generated image binary for a generation.
 * Returns { data: Buffer, mimeType: string } or null if not available.
 */
export async function getImageData(generationId: string, companyId: string) {
  const generation = await prisma.aIGeneration.findUnique({
    where: { id: generationId },
    include: { project: { select: { companyId: true } } },
  });

  if (!generation || generation.project.companyId !== companyId) {
    throw new NotFoundError("Generation", generationId);
  }

  if (!generation.imageData || !generation.imageMimeType) {
    return null;
  }

  return {
    data: Buffer.from(generation.imageData, "base64"),
    mimeType: generation.imageMimeType,
  };
}

/**
 * Create a new AI generation for a project.
 *
 * Entitlement model (post-credit-removal):
 * - The shared `gateAIAction` enforces subscription state and rolling-window
 *   usage caps (daily/weekly/monthly) drawn from the user's plan.
 * - On block, gateAIAction throws PaywallError with the variant
 *   (TRIAL_OFFER / SUBSCRIBE_NO_TRIAL / USAGE_LIMIT_<window>) the iOS client
 *   should render.
 * - On allow, we create the generation, log activity, and record a UsageEvent
 *   so the rolling cap reflects this call.
 */
export async function create(
  projectId: string,
  companyId: string,
  userId: string,
  data: CreateGenerationInput,
) {
  const project = await verifyProjectOwnership(projectId, companyId);
  // ZIP gives the prompt library localized supplier search hints; a missing
  // value just falls back to nationally-searchable queries — no hard
  // dependency.
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { zip: true },
  });
  const imageContext = buildImageContext(project, company?.zip ?? null);
  imageContext.materials = toMaterialSpecs(data.materials);
  // A saved project/company default or a legacy client's auto-enabled
  // Boolean is insufficient. A separate request ID marks this action.
  const previewId = data.generate_preview === true ? data.preview_request_id?.toLowerCase() : undefined;
  const shouldGenerateImage = Boolean(previewId);
  const imageOnly = shouldGenerateImage && data.image_only === true;
  const local = data.device_draft ? {
    ...deviceSuggestions(data.device_draft, imageContext.qualityTier),
    notes: {
      overview: data.device_draft.overview,
      assumptions: data.device_draft.assumptions,
      exclusions: data.device_draft.exclusions,
    },
  } : undefined;
  const systemPrompt = shouldGenerateImage ? getSystemPrompt(imageContext) : null;

  // Serialize identical submissions before reserving usage. Activity and
  // usage commit with the job, so even a replay after a lost response or
  // completed refund cannot spend another credit for the same preview.
  const { generation, reservation, replay } = await prisma.$transaction(async (tx) => {
    if (previewId) {
      const key = `${companyId}:${projectId}:${userId}:${previewId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('preview'), hashtext(${key}))::text`;
      const previous = await tx.activityLogEntry.findFirst({
        where: { projectId, userId, action: 'GENERATION_STARTED',
          metadataJson: { path: ['preview_request_id'], equals: previewId } },
        select: { entityId: true },
      });
      if (previous) {
        const job = previous.entityId && await tx.aIGeneration.findFirst({
          where: { id: previous.entityId, projectId }, select: GENERATION_DTO_SELECT,
        });
        if (!job || job.prompt !== data.prompt) throw new ConflictError('Preview request already used.');
        return { generation: job, reservation: undefined, replay: true };
      }
    }
    const reservation = await gateAIAction({ userId, companyId, metric: 'AI_GENERATION' }, tx);
    const gen = await tx.aIGeneration.create({
      data: {
        projectId,
        prompt: data.prompt,
        systemPrompt,
        status: "QUEUED",
        qualityTier: imageContext.qualityTier as
          | "STANDARD"
          | "PREMIUM"
          | "LUXURY",
      },
    });
    await linkGenerationReservation(tx, reservation, gen.id, projectId, companyId, shouldGenerateImage);
    await tx.activityLogEntry.create({
      data: {
        projectId,
        userId,
        action: "GENERATION_STARTED",
        description: imageOnly ? 'Design preview requested' : 'AI estimate requested',
        entityId: gen.id,
        metadataJson: { generation_id: gen.id, preview_required: shouldGenerateImage,
          preview_request_id: previewId ?? null,
          text_source: imageOnly ? null : data.device_draft ? 'device' : 'deepseek',
          usage_event_id: reservation?.eventId ?? null },
      },
    });
    return { generation: gen, reservation, replay: false };
  });
  if (replay) return generation;
  await invalidateCache(CacheKeys.entitlement(userId));

  // Record usage AFTER successful creation so a failed write doesn't burn cap.
  if (!reservation) await recordUsage(userId, companyId, "AI_GENERATION", {
    projectId, generationId: generation.id, kind: shouldGenerateImage ? "image_preview" : "estimate_suggestions",
  });

  // Fire-and-forget background processing. When shouldGenerateImage is
  // false this produces a text-only estimate (no preview image).
  processGeneration(
    generation.id,
    data.prompt,
    imageContext,
    projectId,
    companyId,
    userId,
    shouldGenerateImage,
    imageOnly,
    local,
  ).catch(() => {});

  return generation;
}

/**
 * Public (no-auth) image data retrieval by generation ID.
 * Used for serving images to AsyncImage / <img> without auth headers.
 * Security: generation IDs are CUIDs (unguessable).
 */
export async function getPublicImageData(generationId: string) {
  const generation = await prisma.aIGeneration.findUnique({
    where: { id: generationId },
    select: { imageData: true, imageMimeType: true },
  });

  if (!generation?.imageData || !generation?.imageMimeType) {
    return null;
  }

  return {
    data: Buffer.from(generation.imageData, "base64"),
    mimeType: generation.imageMimeType,
  };
}
