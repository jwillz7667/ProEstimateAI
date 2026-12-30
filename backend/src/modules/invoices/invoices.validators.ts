import { z } from "zod";

export const createInvoiceSchema = z.object({
  project_id: z.string().min(1, "project_id is required"),
  client_id: z.string().min(1, "client_id is required"),
  estimate_id: z.string().min(1).nullable().optional(),
  proposal_id: z.string().nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
  issued_date: z.string().datetime().nullable().optional(),
  due_date: z.string().datetime().nullable().optional(),
  discount_amount: z.number().min(0).nullable().optional(),
  payment_instructions: z.string().max(50000).nullable().optional(),
  currency_code: z.string().max(10).nullable().optional(),
});

export const updateInvoiceSchema = z.object({
  status: z
    .enum([
      "draft",
      "sent",
      "viewed",
      "partially_paid",
      "paid",
      "overdue",
      "void",
    ])
    .optional(),
  notes: z.string().max(10000).nullable().optional(),
  proposal_id: z.string().nullable().optional(),
  issued_date: z.string().datetime().nullable().optional(),
  due_date: z.string().datetime().nullable().optional(),
  discount_amount: z.number().min(0).nullable().optional(),
  payment_instructions: z.string().max(50000).nullable().optional(),
  currency_code: z.string().max(10).nullable().optional(),
  amount_paid: z.number().finite().min(0).max(9999999999.99).optional(),
  expected_amount_paid: z
    .number()
    .finite()
    .min(0)
    .max(9999999999.99)
    .optional(),
});

// The client must echo the revision it reviewed, including milliseconds.
const invoiceRevision = z.string().datetime({ precision: 3 });
export const sendInvoiceSchema = z
  .object({ expected_updated_at: invoiceRevision.optional() })
  .strict()
  .default({});

export const auditAdjustmentSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    expected_updated_at: invoiceRevision,
    name: z.string().trim().min(1).max(500),
    amount: z.number().finite().min(0.01).max(9999999999.99)
      .refine((amount) => Number(amount.toFixed(2)) === amount,
        "Use at most two decimal places"),
  }).strict(),
  z.object({
    action: z.literal("remove"),
    expected_updated_at: invoiceRevision,
    line_item_id: z.string().trim().min(1).max(128),
  }).strict(),
]);
export type AuditAdjustmentInput = z.infer<typeof auditAdjustmentSchema>;

// Body for POST /v1/estimates/:id/convert-to-invoice. Every field is an
// optional override; an empty body produces a faithful DRAFT invoice mirroring
// the estimate. The money is taken from the estimate, never the request.
export const convertEstimateToInvoiceSchema = z
  .object({
    due_date: z.string().datetime().nullable().optional(),
    notes: z.string().max(10000).nullable().optional(),
    payment_instructions: z.string().max(50000).nullable().optional(),
  })
  .strict();

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;
export type ConvertEstimateToInvoiceInput = z.infer<
  typeof convertEstimateToInvoiceSchema
>;
