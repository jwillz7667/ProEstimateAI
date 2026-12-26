import PDFDocument from 'pdfkit';
import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateInvoicePDF, generateProposalPDF } from './pdf.service';

const findInvoice = vi.hoisted(() => vi.fn());
vi.mock('../../config/database', () => ({ prisma: { invoice: { findFirst: findInvoice } } }));
vi.mock('../../lib/admin', () => ({ isAdminUser: async () => true }));
vi.mock('../../lib/account-trial', () => ({}));
vi.mock('../proposals/proposals.service', () => ({ getForRendering: async () => ({ createdAt: new Date() }) }));
const proposalDocument = vi.hoisted(() => vi.fn());
vi.mock('../proposals/proposals.share-dto', () => ({ toSharedProposalDto: proposalDocument }));
vi.mock('../commerce/entitlement-gate', () => ({
  gateAIAction: async () => undefined,
  runReservedAction: (_reservation: unknown, action: () => Promise<Buffer>) => action(),
}));

afterEach(() => vi.restoreAllMocks());

async function renderInvoice(currencyCode: string | null, total = '1234.56') {
  const amount = new Prisma.Decimal(total);
  findInvoice.mockResolvedValueOnce({
    companyId: 'company', company: { name: 'Sample' }, client: { name: 'Client' },
    project: { title: 'Kitchen' }, invoiceNumber: 'INV-1', status: 'PARTIALLY_PAID', currencyCode,
    lineItems: [{ name: 'Labor', quantity: 1, unit: 'lot', unitCost: amount, lineTotal: amount }],
    subtotal: amount, taxAmount: 20, discountAmount: 20, totalAmount: amount,
    amountPaid: 100, creditAmount: 25, amountDue: amount.minus(125),
  });
  // Measure with the actual PDFKit font and size at each draw call. Wrapping a price
  // onto two lines can put the cents or currency code in the following row.
  const amounts: string[] = [];
  const prototype: PDFKit.PDFDocument = PDFDocument.prototype;
  const pages = vi.spyOn(prototype, 'addPage');
  const draw = prototype.text;
  vi.spyOn(prototype, 'text').mockImplementation(function (
    this: PDFKit.PDFDocument, text: string, x?: number | PDFKit.Mixins.TextOptions, y?: number,
    options?: PDFKit.Mixins.TextOptions,
  ) {
    if (/\d\.\d\d$/.test(text)) {
      amounts.push(text);
      expect(this.widthOfString(text), text).toBeLessThanOrEqual(options?.width ?? 0);
    }
    return Reflect.apply(draw, this, [text, x, y, options]);
  });
  const pdf = await generateInvoicePDF('invoice', 'company', 'user');
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pages).toHaveBeenCalledTimes(1);
  return amounts;
}

describe('invoice PDF currency', () => {
  it('uses the invoice currency for both line columns and all summary amounts', async () => {
    expect(await renderInvoice('eur')).toEqual([
      'EUR 1,234.56', 'EUR 1,234.56', 'EUR 1,234.56', 'EUR 20.00', '-EUR 20.00',
      'EUR 1,234.56', 'EUR 100.00', '-EUR 25.00', 'EUR 1,109.56',
    ]);
  });

  it.each(['USD', null, ''])('preserves dollar formatting for %s invoices', async (code) => {
    const amounts = await renderInvoice(code);
    expect(amounts[0]).toBe('$1,234.56');
    expect(amounts.at(-1)).toBe('$1,109.56');
  });

  it('keeps the maximum invoice amount and its currency together in every column', async () => {
    const amounts = await renderInvoice('CAD', '9999999999.99');
    expect(amounts[0]).toBe('CAD 9,999,999,999.99');
    expect(amounts.at(-1)).toBe('CAD 9,999,999,874.99');
  });

  it('does not print arbitrary labels or assume dollars for a malformed legacy code', async () => {
    expect((await renderInvoice('EU\nR'))[0]).toBe('? 1,234.56');
  });
});

describe('PDF footers', () => {
  it.each([
    ['Thank you', 1],
    [Array.from({ length: 100 }, (_, i) => `Term ${i}`).join('\n'), 2],
  ] as const)('numbers only content pages and preserves the full proposal footer (case %#)', async (footer, expectedPages) => {
    proposalDocument.mockReturnValue({
      company: { name: 'Sample' }, project: { title: 'Kitchen' }, proposal: { footer_text: footer },
      estimate: { line_items: [], total_amount: 0 },
    });
    const prototype: PDFKit.PDFDocument = PDFDocument.prototype;
    const pages = vi.spyOn(prototype, 'addPage');
    const text = vi.spyOn(prototype, 'text');
    await generateProposalPDF('proposal', 'company', 'user');
    expect(pages).toHaveBeenCalledTimes(expectedPages);
    const labels = text.mock.calls.map(([value]) => value);
    expect(labels).toContain(footer);
    expect(labels).toContain(`Page ${expectedPages} of ${expectedPages}`);
  });
});
