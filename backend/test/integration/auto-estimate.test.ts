import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/config/database';
import * as estimates from '../../src/modules/estimates/estimates.service';
import * as items from '../../src/modules/estimate-line-items/estimate-line-items.service';
import { autoCreateEstimate } from '../../src/modules/generations/generations.service';

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "Company", "Plan" RESTART IDENTITY CASCADE');
});

async function fixture() {
  const company = await prisma.company.create({ data: { name: 'Auto estimate tests', defaultTaxRate: 0 } });
  const user = await prisma.user.create({
    data: { companyId: company.id, email: `${randomUUID()}@example.test`, fullName: 'Estimator' },
  });
  const project = await prisma.project.create({
    data: { companyId: company.id, title: 'Kitchen', projectType: 'KITCHEN' },
  });
  const generation = await prisma.aIGeneration.create({
    data: { projectId: project.id, prompt: 'Modern kitchen', status: 'COMPLETED' },
  });
  const material = await prisma.materialSuggestion.create({
    data: {
      generationId: generation.id, projectId: project.id, name: 'Quartz countertop',
      category: 'Countertops', estimatedCost: 80, unit: 'sq ft', quantity: 30,
      isSelected: true, sortOrder: 0,
    },
  });
  return { company, user, project, material };
}

describe('AI auto-estimate', () => {
  it('never rewrites a sent estimate and starts a fresh AI draft instead', async () => {
    const t = await fixture();
    const sent = await estimates.create(t.company.id, t.user.id, {
      project_id: t.project.id, title: 'AI-Generated Estimate',
    });
    await items.create(sent.id, t.company.id, {
      category: 'materials', name: 'Agreed cabinets', quantity: 1, unit: 'job',
      unit_cost: 5000, tax_rate: 0, markup_percent: 0, sort_order: 0,
    });
    await prisma.estimate.update({ where: { id: sent.id }, data: { status: 'SENT' } });

    await autoCreateEstimate(t.project.id, t.company.id, t.user.id, [t.material.id], 'KITCHEN', 'STANDARD');

    const sentItems = await prisma.estimateLineItem.findMany({ where: { estimateId: sent.id } });
    expect(sentItems.map((i) => i.name)).toEqual(['Agreed cabinets']);
    const drafts = await prisma.estimate.findMany({
      where: { projectId: t.project.id, status: 'DRAFT' },
      include: { lineItems: true },
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].lineItems.map((i) => i.name)).toContain('Quartz countertop');
  });

  it('repopulates its own AI draft in place and applies a 0% company tax rate', async () => {
    const t = await fixture();
    await autoCreateEstimate(t.project.id, t.company.id, t.user.id, [t.material.id], 'KITCHEN', 'STANDARD');
    await autoCreateEstimate(t.project.id, t.company.id, t.user.id, [t.material.id], 'KITCHEN', 'STANDARD');

    const all = await prisma.estimate.findMany({ where: { projectId: t.project.id }, include: { lineItems: true } });
    expect(all).toHaveLength(1);
    const countertops = all[0].lineItems.filter((i) => i.name === 'Quartz countertop');
    expect(countertops).toHaveLength(1);
    expect(Number(countertops[0].taxRate)).toBe(0);
  });
});
