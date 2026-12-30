import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/config/database";
import { signAccessToken } from "../../src/lib/jwt";
import { toInvoiceDto } from "../../src/modules/invoices/invoices.dto";

// Exercise the actual authenticated routes, body validators and PostgreSQL
// transactions. Clients deliberately have no email, including in send tests.
let server: Server;
let base: string;
beforeAll(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  base = `http://127.0.0.1:${address.port}/v1`;
});
afterAll(async () => {
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "Company" RESTART IDENTITY CASCADE');
});

async function fixture() {
  const { id: companyId } = await prisma.company.create({
    data: { name: "Audit test", defaultTaxRate: 8.25 },
  });
  const user = await prisma.user.create({
    data: { companyId, fullName: "Test user", email: `${randomUUID()}@example.test` },
  });
  const client = await prisma.client.create({ data: { companyId, name: "Test client" } });
  const project = await prisma.project.create({
    data: { companyId, clientId: client.id, title: "Repair", projectType: "KITCHEN" },
  });
  const ids = { companyId, clientId: client.id, projectId: project.id };
  const invoice = await prisma.invoice.create({
    data: {
      ...ids, invoiceNumber: "INV-1", subtotal: 100, taxAmount: 5,
      discountAmount: 10, totalAmount: 95, amountDue: 95,
      // Simulate a prior writer with a fast clock to test monotonicity.
      updatedAt: new Date(Date.now() + 60_000),
      lineItems: { create: {
        name: "Repair", unit: "lot", quantity: 1, unitCost: 100, lineTotal: 100,
        taxRate: 0.05, sortOrder: 7,
      } },
    },
    include: { lineItems: true },
  });
  const token = signAccessToken({ companyId, userId: user.id });
  const path = `/invoices/${invoice.id}`;
  const version = invoice.updatedAt.toISOString();
  const add = { action: "add", name: "  Trim  ", amount: 20.25, expected_updated_at: version };
  return { ids, token, invoice, version, path, url: path + "/audit-adjustments", add };
}

async function request(path: string, token: string, body?: unknown, method = "POST") {
  return fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("invoice audit adjustments", () => {
  it("adds and removes one line with server tax, preserving prior tax and discount", async () => {
    const { token, invoice, version, url, add } = await fixture();
    const response = await request(url, token, add);
    expect(response.status).toBe(200);
    const { data } = await response.json() as { data: ReturnType<typeof toInvoiceDto> };
    const saved = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(data).toEqual(toInvoiceDto(saved));
    expect(data).toMatchObject({
      status: "draft", subtotal: 120.25, tax_amount: 6.67, discount_amount: 10,
      total_amount: 116.92, amount_due: 116.92, amount_paid: 0, sent_at: null,
    });
    expect(Date.parse(data.updated_at)).toBeGreaterThan(Date.parse(version));
    const lines = await prisma.invoiceLineItem.findMany({
      where: { invoiceId: invoice.id }, orderBy: { sortOrder: "asc" },
    });
    expect(lines).toHaveLength(2);
    expect(lines[0].id).toBe(invoice.lineItems[0].id);
    expect(lines[1]).toMatchObject({ name: "Trim", unit: "each", sortOrder: 8 });
    expect(Number(lines[1].quantity)).toBe(1);
    expect(Number(lines[1].unitCost)).toBe(20.25);
    expect(Number(lines[1].taxRate)).toBe(0.0825);

    const remove = { action: "remove", line_item_id: lines[1].id, expected_updated_at: data.updated_at };
    const result = await request(url, token, remove);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      data: { subtotal: 100, tax_amount: 5, total_amount: 95, amount_due: 95 },
    });
    expect((await request(url, token, remove)).status).toBe(409);
    expect(await prisma.invoiceLineItem.count()).toBe(1);
  });

  it("serializes simultaneous approvals and rejects a replay of the same revision", async () => {
    const { url, token, add } = await fixture();
    const results = await Promise.all([request(url, token, add), request(url, token, add)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await request(url, token, add)).status).toBe(409);
    expect(await prisma.invoiceLineItem.count()).toBe(2);
  });

  it("rejects anonymous users, foreign invoices and lines from another invoice", async () => {
    const t = await fixture();
    const foreign = await fixture();
    const other = await prisma.invoice.create({ data: { ...t.ids, invoiceNumber: "INV-2" } });
    expect((await request(t.url, "", t.add)).status).toBe(401);
    expect((await request(t.url, foreign.token, t.add)).status).toBe(404);
    const remove = { action: "remove", line_item_id: t.invoice.lineItems[0].id };
    expect((await request(foreign.url, foreign.token, {
      ...remove, expected_updated_at: foreign.version,
    })).status).toBe(404);
    expect((await request(`/invoices/${other.id}/audit-adjustments`, t.token, {
      ...remove, expected_updated_at: other.updatedAt.toISOString(),
    })).status).toBe(404);
    expect(await prisma.invoiceLineItem.count()).toBe(2);
  });

  it("rejects non-drafts and recorded payments even when the supplied revision matches", async () => {
    const { invoice, token, add, url, path } = await fixture();
    for (const status of ["SENT", "PAID", "VOID", "PARTIALLY_PAID", "DRAFT"] as const) {
      const current = await prisma.invoice.update({
        where: { id: invoice.id }, data: { status, amountPaid: status === "DRAFT" ? 1 : 0 },
      });
      const check = { expected_updated_at: current.updatedAt.toISOString() };
      expect((await request(url, token, { ...add, ...check })).status).toBe(409);
      expect((await request(path + "/send", token, check)).status).toBe(409);
    }
    expect(await prisma.invoiceLineItem.count()).toBe(1);
    expect(await prisma.activityLogEntry.count()).toBe(0);
  });

  it("invalidates reviewed edits and sends after a legacy label edit, then sends once", async () => {
    const { invoice, token, version, add, url, path } = await fixture();
    const linePath = `/invoice-line-items/${invoice.lineItems[0].id}`;
    expect((await request(linePath, token, { name: "New label" }, "PATCH")).status).toBe(200);
    expect((await request(url, token, add)).status).toBe(409);
    const send = path + "/send";
    expect((await request(send, token, { expected_updated_at: version })).status).toBe(409);
    expect(await prisma.activityLogEntry.count()).toBe(0);
    const fresh = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(fresh.status).toBe("DRAFT");
    expect(fresh.updatedAt.getTime()).toBeGreaterThan(invoice.updatedAt.getTime());
    const check = { expected_updated_at: fresh.updatedAt.toISOString() };
    expect((await request(send, token, check)).status).toBe(200);
    expect((await request(send, token, check)).status).toBe(409);
    expect(await prisma.activityLogEntry.count({ where: { action: "INVOICE_SENT" } })).toBe(1);
  });

  it("keeps the older bodyless send route working", async () => {
    const { token, path } = await fixture();
    expect((await request(path + "/send", token)).status).toBe(200);
  });

  it("rejects invalid money, hidden fields, ambiguous actions and missing revisions atomically", async () => {
    const { url, token, invoice, add, version } = await fixture();
    for (const overrides of [
      { amount: 0 }, { amount: -1 }, { amount: 1.001 }, { amount: "1.23" },
      { amount: 9999999999.99 }, // Allowed line, overflowing the invoice header.
      { name: "  " }, { tax_rate: 0 }, { expected_updated_at: undefined },
      { expected_updated_at: version.replace(/\.\d{3}Z$/, "Z") },
      { action: "remove", line_item_id: invoice.lineItems[0].id },
      { action: "send" },
    ]) {
      expect((await request(url, token, { ...add, ...overrides })).status).toBe(400);
    }
    expect(await prisma.invoiceLineItem.count()).toBe(1);
    const current = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(current.updatedAt.toISOString()).toBe(version);
  });
});
