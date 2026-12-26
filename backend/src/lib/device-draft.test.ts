import { describe, expect, it, vi } from 'vitest';
import { deviceDraftSchema, deviceSuggestions, type DeviceDraft } from './device-draft';
import { estimateFromDeviceDraft, type EstimateGenContext } from './estimate-gen';
import { generateEstimateSchema } from '../modules/estimates/estimates.validators';

vi.mock('../config/env', () => ({ env: {} }));
vi.mock('../config/logger', () => ({ logger: { info: vi.fn() } }));

const material = { name: 'Floor tile', unit: 'sq ft', quantity: 10, unit_cost: 4 };
const task = { name: 'Install tile', hours: 2, hourly_rate: 85 };
const draft: DeviceDraft = {
  overview: 'Replace broken tiles.', assumptions: '', exclusions: '',
  materials: [material], labor: [task],
};
const context: EstimateGenContext = {
  projectType: 'BATHROOM', qualityTier: 'STANDARD', projectTitle: 'Bath', companyName: 'Company',
  selectedMaterials: [],
};

describe('optional device draft', () => {
  it('retains project-only requests and parses the device wire contract without coercion', () => {
    const old = { project_id: 'project' };
    expect(generateEstimateSchema.parse(old)).toEqual(old);
    expect(generateEstimateSchema.parse({ ...old, device_draft: draft }).device_draft).toEqual(draft);
    expect(deviceDraftSchema.parse({ ...draft, overview: '  Baño  ', materials: [] }).overview).toBe('Baño');
    expect(deviceDraftSchema.safeParse({
      ...draft, materials: Array(10).fill(material), labor: Array(6).fill(task),
    }).success).toBe(true);
  });

  it.each([
    null, {}, { ...draft, overview: ' ' }, { ...draft, overview: 'a'.repeat(501) },
    { ...draft, exclusions: 'a'.repeat(401) }, { ...draft, assumptions: 'a'.repeat(401) },
    { ...draft, total_amount: 1 }, { ...draft, project_id: 'other' },
    { ...draft, materials: Array(11).fill(material) },
    { ...draft, labor: [] }, { ...draft, labor: Array(7).fill(task) },
    ...[
      { quantity: 0 }, { quantity: 0.004 }, { quantity: 100001 }, { quantity: '1' },
      { unit_cost: -1 }, { unit_cost: 100001 }, { unit_cost: Infinity }, { unit_cost: 0.001 },
      { name: ' ' }, { name: 'x'.repeat(101) }, { name: 'a\nb' }, { name: 'a\0b' }, { name: '\ud800' },
      { unit: ' ' }, { unit: 'x'.repeat(25) }, { tax_rate: 1 }, { markup_percent: 50 },
    ].map(patch => ({ ...draft, materials: [{ ...material, ...patch }] })),
    ...[
      { hours: 0 }, { hours: 10001 }, { hours: NaN }, { hourly_rate: 0 }, { hourly_rate: 1001 },
      { hourly_rate: '60' }, { name: '' }, { name: 'x'.repeat(101) }, { amount: 100 },
    ].map(patch => ({ ...draft, labor: [{ ...task, ...patch }] })),
  ])('rejects malformed, out-of-range or unauthorized fields, case %#', device_draft => {
    expect(generateEstimateSchema.safeParse({ project_id: 'p', device_draft }).success).toBe(false);
  });

  it('rejects aggregate overflow including labor, before and after tier adjustment', () => {
    const large = { ...material, quantity: 50000, unit_cost: 99999.99 };
    expect(deviceDraftSchema.safeParse({
      ...draft, materials: [large, large], labor: [{ ...task, hours: 10, hourly_rate: 100 }],
    }).success).toBe(false);
    const pool = { name: 'Pool shell', unit: 'each', quantity: 100000, unit_cost: 1 };
    const belowFloor = deviceDraftSchema.parse({ ...draft, materials: [pool, pool] });
    expect(() => deviceSuggestions(belowFloor, 'LUXURY')).toThrow(/supported total/);
  });
});

describe('server pricing for a device draft', () => {
  it('applies category, tier and hours bounds to the same suggestions used by the auto-estimate', () => {
    const result = deviceSuggestions({
      ...draft, materials: [{ ...material, unit_cost: 999 }], labor: [{ ...task, hours: 0.2, hourly_rate: 1 }],
    }, 'premium');
    expect(result.materials[0]).toMatchObject({ category: 'tile', estimatedCost: 32, quantity: 10, sortOrder: 0 });
    expect(result.labor[0]).toMatchObject({ taskName: task.name, hoursEstimate: 1, ratePerHour: 95 });
    expect(deviceSuggestions(draft, null).materials[0].estimatedCost).toBe(4);
    expect(deviceSuggestions(draft, 'LUXURY').labor[0].ratePerHour).toBe(135);
  });

  it('keeps selected prices once, prices supplies separately and honors the most specific hourly rule', () => {
    const result = estimateFromDeviceDraft({
      ...context, defaultMarkupPercent: 50, defaultTaxRate: 0.0825, laborMarkupPercent: 0,
      selectedMaterials: [{ name: 'Floor  Tile', category: 'tile', unit: 'sq ft', quantity: 2, estimatedCost: 55 }],
      pricingProfile: {
        defaultMarkupPercent: 15, contingencyPercent: 5, wasteFactor: 0,
        laborRates: [
          { category: 'General labor', ratePerHour: 70 },
          { category: 'Install tile', ratePerHour: 200, rateType: 'flat' },
          { category: 'Tile', ratePerHour: 105, minimumHours: 3 },
        ],
      },
    }, { ...draft, materials: [material, { name: 'Grout', unit: 'bag', quantity: 1, unit_cost: 18 }] });
    expect(result.lineItems).toMatchObject([
      { name: 'Floor  Tile', unitCost: 55, quantity: 2, markupPercent: 15, taxRate: 0.0825 },
      { name: 'Grout', unitCost: 18, quantity: 1, markupPercent: 15, taxRate: 0.0825 },
      { name: 'Install tile', unitCost: 105, quantity: 3, markupPercent: 0, taxRate: 0 },
    ]);
  });

  it('honors explicit zeros, never invents a tax rate, and retains the server labor floor', () => {
    const result = estimateFromDeviceDraft({
      ...context, defaultTaxRate: 0, defaultMarkupPercent: 0,
    }, { ...draft, materials: [{ ...material, quantity: 1000 }] });
    expect(result.lineItems[0]).toMatchObject({ markupPercent: 0, taxRate: 0 });
    expect(result.lineItems[1]).toMatchObject({ markupPercent: 25, taxRate: 0 });
    expect(result.lineItems[2]).toMatchObject({ category: 'labor', unitCost: 65, markupPercent: 0, taxRate: 0 });
    expect(estimateFromDeviceDraft(context, draft).lineItems[0].taxRate).toBe(0);
  });
});
