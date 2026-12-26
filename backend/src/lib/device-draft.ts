import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { ValidationError } from './errors';
import { MAX_ESTIMATE_MONEY } from './estimate-money';
import { floorBillableHours } from './labor-pricing';
import type { GeneratedMaterial, LaborEstimate } from './material-gen';
import { clampLaborRate, clampMaterialCost, inferBoundsCategory, normalizeTier } from './prompts/tier-bounds';

// Trim first and reject text that cannot be represented in PostgreSQL. Never
// accept IDs, tax rates, markups, totals or approval flags from a device model.
const text = (max: number) => z.string().trim().max(max)
  .refine(value => !value.includes('\0') && !/\p{Surrogate}/u.test(value), 'Invalid text');
const label = (max: number) => text(max)
  .refine(value => value.length > 0 && !/[\r\n]/.test(value), 'Enter a single-line label');
const materialValue = z.number().finite().min(0.005).max(100_000);

const draft = z.object({
  overview: text(500).refine(value => value.length > 0, 'Overview is required'),
  assumptions: text(400),
  exclusions: text(400),
  materials: z.array(z.object({
    name: label(100),
    unit: label(24),
    quantity: materialValue,
    unit_cost: materialValue,
  }).strict()).max(10),
  labor: z.array(z.object({
    name: label(100),
    hours: z.number().finite().positive().max(10_000),
    hourly_rate: z.number().finite().positive().max(1_000),
  }).strict()).min(1).max(6),
}).strict();

// Check the combined suggestion at column precision, then check again after
// applying tier floors. The estimate service still computes authoritative
// totals (including selected materials, markup and tax) before writing.
function lineAmount(quantity: number, rate: number) {
  return new Prisma.Decimal(quantity).toDecimalPlaces(2)
    .times(new Prisma.Decimal(rate).toDecimalPlaces(2)).toDecimalPlaces(2);
}

export const deviceDraftSchema = draft.refine(value => {
  if (value.materials.length > 10 || value.labor.length > 6) return false;
  const total = value.materials.reduce((sum, item) => sum.plus(lineAmount(item.quantity, item.unit_cost)), new Prisma.Decimal(0));
  return value.labor.reduce((sum, item) => sum.plus(lineAmount(item.hours, item.hourly_rate)), total).lte(MAX_ESTIMATE_MONEY);
}, 'The suggested amounts exceed the supported total');

export type DeviceDraft = z.infer<typeof deviceDraftSchema>;

export function deviceSuggestions(
  draft: DeviceDraft,
  qualityTier: string | null | undefined,
): { materials: GeneratedMaterial[]; labor: LaborEstimate[] } {
  const tier = normalizeTier(qualityTier);
  const materials = draft.materials.map(({ name, unit, quantity, unit_cost }, sortOrder) => {
    const category = inferBoundsCategory(name, unit) ?? 'other';
    return {
      name, category, unit, quantity, sortOrder,
      estimatedCost: clampMaterialCost(category, unit, unit_cost, tier).estimatedCost,
      supplierSearchQuery: name,
    };
  });
  const labor = draft.labor.map(({ name, hours, hourly_rate }) => ({
    taskName: name,
    category: 'General Labor',
    hoursEstimate: floorBillableHours(hours),
    ratePerHour: clampLaborRate(hourly_rate, tier).estimatedCost,
  }));
  const subtotal = materials.reduce((sum, item) => sum.plus(lineAmount(item.quantity, item.estimatedCost)), new Prisma.Decimal(0));
  const total = labor.reduce((sum, item) => sum.plus(lineAmount(item.hoursEstimate, item.ratePerHour)), subtotal);
  if (total.gt(MAX_ESTIMATE_MONEY)) throw new ValidationError('The suggested amounts exceed the supported total');
  return { materials, labor };
}
