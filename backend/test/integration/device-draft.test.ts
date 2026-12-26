import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/config/database';
import { bootstrapCatalog } from '../../src/lib/catalog-bootstrap';
import { deviceDraftSchema } from '../../src/lib/device-draft';
import { generateAI } from '../../src/modules/estimates/estimates.service';
import { completedAccountTrial, resetCommerceTables } from './helpers';

const draft = deviceDraftSchema.parse({
  overview: 'Replace the tile.', assumptions: 'Level substrate.', exclusions: 'No plumbing.',
  materials: [{ name: 'Floor tile', quantity: 100, unit: 'sq ft', unit_cost: 4 }],
  labor: [{ name: 'Install tile', hours: 1, hourly_rate: 1 }],
});

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  await resetCommerceTables();
  await bootstrapCatalog(prisma);
});
afterEach(() => vi.unstubAllGlobals());

async function fixture(status: 'PRO_ACTIVE' | 'FREE' = 'PRO_ACTIVE') {
  const company = await prisma.company.create({ data: {
    name: 'Synthetic contractor', defaultTaxRate: 8.25, defaultMarkupPercent: 50, laborMarkupPercent: 25,
  } });
  const user = await prisma.user.create({ data: {
    companyId: company.id, email: `${randomUUID()}@example.test`, fullName: 'Estimator',
  } });
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: status === 'FREE' ? 'FREE_STARTER' : 'PRO_MONTHLY' } });
  await prisma.userEntitlement.create({ data: {
    userId: user.id, companyId: company.id, planId: plan.id, status, ...completedAccountTrial(),
    renewalDate: status === 'PRO_ACTIVE' ? new Date(Date.now() + 86_400_000) : null,
  } });
  const project = await prisma.project.create({ data: {
    companyId: company.id, projectType: 'BATHROOM', qualityTier: 'PREMIUM', title: 'Bathroom floor',
  } });
  return { company, user, project };
}

describe('device estimates', () => {
  it('stores one reviewable draft at the saved prices and charges one estimate without calling a provider', async () => {
    const { company, user, project } = await fixture();
    const profile = await prisma.pricingProfile.create({ data: {
      companyId: company.id, name: 'Company rates', isDefault: true, defaultMarkupPercent: 10,
      laborRates: { create: { category: 'Tile', ratePerHour: 100, minimumHours: 2 } },
    } });
    await prisma.aIGeneration.create({ data: {
      projectId: project.id, prompt: 'Tile', status: 'COMPLETED',
      materials: { create: [
        { projectId: project.id, category: 'tile', name: 'Floor Tile', quantity: 2, unit: 'sq ft', estimatedCost: 50, isSelected: true },
        { projectId: project.id, category: 'Labor - Tile', name: 'Installer', quantity: 8, unit: 'hour', estimatedCost: 70, isSelected: true },
      ] },
    } });

    const saved = await generateAI(company.id, user.id, project.id, draft);
    expect(fetch).not.toHaveBeenCalled();
    expect(saved).toMatchObject({
      status: 'DRAFT', title: project.title, qualityTier: 'PREMIUM', pricingProfileId: profile.id,
      notes: draft.overview, assumptions: draft.assumptions, exclusions: draft.exclusions,
    });
    const lines = await prisma.estimateLineItem.findMany({ where: { estimateId: saved.id }, orderBy: { sortOrder: 'asc' } });
    expect(lines.map(line => [line.name, line.priceOrigin, Number(line.lineTotal), Number(line.taxRate)])).toEqual([
      ['Floor Tile', 'AI_SUGGESTED', 110, 0.0825],
      ['Install tile', 'AI_SUGGESTED', 250, 0],
    ]);
    expect(saved.taxAmount.toFixed(2)).toBe('9.08');
    expect(saved.totalAmount.toFixed(2)).toBe('369.08');
    expect(await prisma.usageEvent.count({ where: { userId: user.id, metricCode: 'ESTIMATE_GENERATED', quantity: 1 } })).toBe(1);
  });

  it('requires an owned project and the same paid entitlement as a provider estimate', async () => {
    const owner = await fixture();
    const free = await fixture('FREE');
    await expect(generateAI(owner.company.id, owner.user.id, free.project.id, draft)).rejects.toMatchObject({ statusCode: 404 });
    await expect(generateAI(free.company.id, free.user.id, free.project.id, draft)).rejects.toMatchObject({ statusCode: 402 });
    expect(await prisma.usageEvent.count()).toBe(0);
    expect(await prisma.estimate.count()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refunds the reservation and leaves numbering unchanged if company markup exceeds storage precision', async () => {
    const { company, user, project } = await fixture();
    const tooLarge = deviceDraftSchema.parse({
      ...draft, materials: [{ name: 'Pool shell', unit: 'each', quantity: 100000, unit_cost: 80000 }],
    });
    await expect(generateAI(company.id, user.id, project.id, tooLarge)).rejects.toMatchObject({ statusCode: 400 });
    expect(await prisma.usageEvent.count()).toBe(0);
    expect(await prisma.estimate.count()).toBe(0);
    const reloaded = await prisma.company.findUniqueOrThrow({ where: { id: company.id } });
    expect(reloaded.nextEstimateNumber).toBe(company.nextEstimateNumber);
    expect(fetch).not.toHaveBeenCalled();
  });
});
