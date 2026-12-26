import { prisma } from "../../config/database";
import {
  NotFoundError,
  PaywallError,
  ValidationError,
  ConflictError,
} from "../../lib/errors";
import { isAdminUser } from "../../lib/admin";
import { hasEffectiveProAccess } from "../../lib/entitlement-access";
import { readAccessEntitlement } from "../../lib/account-trial";
import {
  PaginationParams,
  paginateResults,
  buildCursorWhere,
} from "../../lib/pagination";
import {
  CreateInvoiceInput,
  UpdateInvoiceInput,
  ConvertEstimateToInvoiceInput,
} from "./invoices.validators";
import { computeInvoiceTotals } from "../invoice-finance/invoice-balance";
import { InvoiceStatus, Prisma } from "@prisma/client";
import { assertScheduleMatchesTotal, recordLegacyBalanceChange } from "../invoice-finance/invoice-finance.service";
import { lockProposalRecipient } from "../proposals/proposal-recipient";
import { assertChangeOrderFirstInvoice, includeChangeOrdersInFirstInvoice } from '../change-orders/change-order-invoice';
import { assertNoActiveCheckout } from "../invoice-checkout/invoice-checkout.policy";
import { estimateFamily, lockContractForInvoice, lockContractForEstimate } from "../change-orders/change-order-locks";
import { lockCompanyPaymentAccess } from "../invoice-checkout/payment-erasure-lock";
import { applyAvailableContractCredits } from "../change-orders/credit-notes.service";

/**
 * Paywall decision for INVOICE_LOCKED placement.
 * Returned when a free-tier user attempts to create an invoice.
 */
const INVOICE_LOCKED_PAYWALL = {
  placement: "INVOICE_LOCKED",
  trigger_reason: "Invoice creation requires Pro subscription",
  blocking: true,
  headline: "Invoicing is a Pro Feature",
  subheadline: "Upgrade to create and send professional invoices",
  primary_cta_title: "Start Free Trial",
  secondary_cta_title: "View Plans",
  show_continue_free: false,
  show_restore_purchases: true,
  recommended_product_id: "proestimate.pro.monthly",
  available_products: null,
};

/**
 * Check whether the user holds a CAN_CREATE_INVOICE entitlement.
 * Reads the user's active entitlement, then inspects the associated Plan's
 * featuresJson array for the CAN_CREATE_INVOICE feature code.
 */
export async function assertCanCreateInvoice(userId: string): Promise<void> {
  if (await isAdminUser(userId)) return;

  const entitlement = await readAccessEntitlement(userId);

  if (!entitlement) {
    throw new PaywallError(
      "Invoice creation requires Pro subscription",
      INVOICE_LOCKED_PAYWALL,
    );
  }

  // featuresJson is stored as an object: { CAN_CREATE_INVOICE: true, ... }
  const features = entitlement.plan.featuresJson as Record<string, unknown>;
  const canCreate = features.CAN_CREATE_INVOICE === true;

  // Also verify the entitlement status permits access
  if (!canCreate || !hasEffectiveProAccess(entitlement)) {
    throw new PaywallError(
      "Invoice creation requires Pro subscription",
      INVOICE_LOCKED_PAYWALL,
    );
  }
}

export async function list(
  companyId: string,
  pagination: PaginationParams,
  projectId?: string,
) {
  const { cursor, pageSize = 25 } = pagination;

  const where: any = { companyId };
  if (projectId) {
    where.projectId = projectId;
  }

  const invoices = await prisma.invoice.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: pageSize + 1,
    ...buildCursorWhere(cursor),
  });

  return paginateResults(invoices, pageSize);
}

export async function getById(id: string, companyId: string) {
  const invoice = await prisma.invoice.findFirst({
    where: { id, companyId },
  });

  if (!invoice) {
    throw new NotFoundError("Invoice", id);
  }

  return invoice;
}

export async function create(
  companyId: string,
  userId: string,
  data: CreateInvoiceInput,
) {
  // Entitlement gate: user must be Pro to create invoices
  await assertCanCreateInvoice(userId);

  // Verify project belongs to company
  const project = await prisma.project.findFirst({
    where: { id: data.project_id, companyId },
    select: { id: true },
  });

  if (!project) {
    throw new NotFoundError("Project", data.project_id);
  }

  // Verify client belongs to company
  const client = await prisma.client.findFirst({
    where: { id: data.client_id, companyId },
  });

  if (!client) {
    throw new NotFoundError("Client", data.client_id);
  }

  // If an estimate_id is provided, verify it belongs to the company
  if (data.estimate_id) {
    const estimate = await prisma.estimate.findFirst({
      where: { id: data.estimate_id, companyId, projectId: data.project_id },
    });

    if (!estimate) {
      throw new NotFoundError("Estimate", data.estimate_id);
    }
    throw new ConflictError("Use Convert estimate to invoice to preserve its approved financial basis. Apply a linked change order for approved additional scope.");
  }

  await verifyProposalOwnership(
    data.proposal_id,
    companyId,
    data.project_id,
    data.estimate_id,
  );

  // Auto-increment invoice number inside a transaction
  const invoice = await prisma.$transaction(async (tx) => {
    await lockCompanyPaymentAccess(tx, companyId);
    // Atomically claim the next number. The increment row-locks the company
    // row, serializing concurrent creates for the same company; a
    // read-then-write under READ COMMITTED would let two transactions read
    // the same value and collide on @@unique([companyId, invoiceNumber])
    // (spurious 500). The returned counter is post-increment, so the number
    // we claimed is one less.
    const company = await tx.company
      .update({
        where: { id: companyId },
        data: { nextInvoiceNumber: { increment: 1 } },
        select: { invoicePrefix: true, nextInvoiceNumber: true },
      })
      .catch((err: unknown) => {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2025"
        ) {
          throw new NotFoundError("Company", companyId);
        }
        throw err;
      });

    const invoiceNumber = `${company.invoicePrefix || "INV"}-${company.nextInvoiceNumber - 1}`;

    // Create the invoice
    const created = await tx.invoice.create({
      data: {
        projectId: data.project_id,
        companyId,
        clientId: data.client_id,
        estimateId: data.estimate_id ?? null,
        proposalId: data.proposal_id ?? null,
        invoiceNumber,
        notes: data.notes ?? null,
        issuedDate: data.issued_date ? new Date(data.issued_date) : null,
        dueDate: data.due_date ? new Date(data.due_date) : null,
        discountAmount: data.discount_amount ?? 0,
        paymentInstructions: data.payment_instructions ?? null,
        currencyCode: data.currency_code ?? null,
      },
    });

    // Log activity
    await tx.activityLogEntry.create({
      data: {
        projectId: data.project_id,
        userId,
        action: "INVOICE_CREATED",
        description: `Invoice ${invoiceNumber} created`,
      },
    });

    return created;
  });

  return invoice;
}

/**
 * Convert an existing estimate into a DRAFT invoice. Pro-gated like manual
 * invoice creation. The invoice mirrors the estimate's money exactly — the
 * pre-tax subtotal, the estimate's tax, and the estimate total are copied
 * verbatim rather than re-derived, so the client is billed precisely what the
 * approved estimate showed (no double-tax, no per-line-vs-company-rate drift).
 * Each estimate line becomes an invoice line; its tax fraction is snapshotted
 * and its marked-up unit price is folded into unitCost, while
 * lineTotal stays the estimate line's pre-tax (markup-inclusive) total.
 */
export async function createFromEstimate(
  companyId: string,
  userId: string,
  estimateId: string,
  data: ConvertEstimateToInvoiceInput,
) {
  // Entitlement gate first: free users get a 402 before any work happens.
  await assertCanCreateInvoice(userId);

  return prisma.$transaction(async (tx) => {
    await lockContractForEstimate(tx, estimateId, companyId);
    const familyForLocks = await estimateFamily(tx, estimateId, companyId);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Estimate" WHERE "companyId"=${companyId} AND id IN (${Prisma.join(familyForLocks.estimateIds)}) ORDER BY id FOR UPDATE`);
    const rows = familyForLocks.estimateIds.includes(estimateId) ? [{ id: estimateId }] : [];
    if (rows.length === 0) throw new NotFoundError("Estimate", estimateId);
    const estimate = await tx.estimate.findFirst({
      where: { id: estimateId, companyId },
      include: {
        lineItems: { orderBy: { sortOrder: "asc" } },
        project: { select: { id: true, clientId: true } },
      },
    });

    if (!estimate) {
      throw new NotFoundError("Estimate", estimateId);
    }

    // Conversion is one financial document per estimate, including retries
    // from older clients without request UUIDs. A revised contract must not
    // invoice its full value again after another version was already billed.
    const existingInvoice = await tx.invoice.findFirst({ where: { estimateId: estimate.id, companyId, status: { not: 'VOID' } }, orderBy: { createdAt: 'asc' } });
    if (existingInvoice) return existingInvoice;
    if (estimate.status !== "APPROVED") throw new ConflictError("The customer must approve the estimate before it can be invoiced.");
    const family = new Set<string>([estimate.id]);
    let parentId = estimate.revisesEstimateId;
    let rootId = estimate.id;
    while (parentId) {
      if (family.has(parentId) || family.size > 1000) throw new ConflictError('This estimate revision history needs review before invoicing.');
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Estimate" WHERE id = ${parentId} AND "companyId" = ${companyId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundError('Estimate', parentId);
      const parent = await tx.estimate.findUniqueOrThrow({ where: { id: parentId }, select: { id: true, revisesEstimateId: true } });
      family.add(parent.id); rootId = parent.id; parentId = parent.revisesEstimateId;
    }
    // The root lock serializes all conversions in a revision family. Include
    // descendants too, so an older client cannot invoice an obsolete version
    // immediately after a newer version was converted.
    let frontier = [rootId];
    const traversed = new Set<string>();
    while (frontier.length) {
      frontier.forEach(id => traversed.add(id));
      const descendants = await tx.estimate.findMany({ where: { companyId, revisesEstimateId: { in: frontier } }, select: { id: true } });
      frontier = descendants.map(item => item.id).filter(id => !traversed.has(id));
      frontier.forEach(id => family.add(id));
      if (family.size > 1000) throw new ConflictError('This estimate revision history needs review before invoicing.');
    }
    const billedVersion = await tx.invoice.findFirst({ where: { companyId, estimateId: { in: [...family] }, status: { not: 'VOID' } }, select: { id: true } });
    if (billedVersion) throw new ConflictError('Another version of this estimate has already been invoiced. Use a separately approved change order for additional scope instead of billing the full contract again.');
    await assertChangeOrderFirstInvoice(tx, companyId, estimate.id);

    await lockProposalRecipient(tx, estimate.projectId, companyId);
    const acceptedProposal = await tx.proposal.findFirst({ where: { estimateId: estimate.id, companyId, status: "APPROVED", sentRecipientClientId: { not: null } }, orderBy: { createdAt: "desc" } });
    const currentProject = await tx.project.findFirstOrThrow({ where: { id: estimate.projectId, companyId }, select: { clientId: true } });
    if (acceptedProposal?.sentRecipientClientId && acceptedProposal.sentRecipientClientId !== currentProject.clientId) throw new ConflictError("The project customer changed after approval. Restore the approved customer or prepare a new customer agreement before invoicing.");

    // An invoice requires a client (Invoice.clientId is non-null). Projects can
    // exist without one, so fail loudly rather than inventing a client.
    const clientId = currentProject.clientId;
    if (!clientId) {
      throw new ValidationError(
        "The estimate's project has no client assigned. Assign a client to the project before converting it to an invoice.",
      );
    }

    const subtotal =
      Number(estimate.subtotalMaterials) +
      Number(estimate.subtotalLabor) +
      Number(estimate.subtotalOther);
    const taxAmount = Number(estimate.taxAmount);
    const discountAmount = Number(estimate.discountAmount);
    const totalAmount = Number(estimate.totalAmount);

    // Same atomic-numbering pattern as create() — increment row-locks the
    // company row so concurrent creates can't collide on the unique number.
    const company = await tx.company
      .update({
        where: { id: companyId },
        data: { nextInvoiceNumber: { increment: 1 } },
        select: { invoicePrefix: true, nextInvoiceNumber: true },
      })
      .catch((err: unknown) => {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2025"
        ) {
          throw new NotFoundError("Company", companyId);
        }
        throw err;
      });

    const invoiceNumber = `${company.invoicePrefix || "INV"}-${company.nextInvoiceNumber - 1}`;

    const created = await tx.invoice.create({
      data: {
        projectId: estimate.projectId,
        companyId,
        clientId,
        estimateId: estimate.id,
        financialBasisLocked: true,
        invoiceNumber,
        subtotal,
        taxAmount,
        discountAmount,
        totalAmount,
        amountPaid: 0,
        amountDue: totalAmount,
        notes: data.notes ?? null,
        dueDate: data.due_date ? new Date(data.due_date) : null,
        paymentInstructions: data.payment_instructions ?? null,
      },
    });

    await includeChangeOrdersInFirstInvoice(tx, companyId, estimate.id, created.id);

    for (let i = 0; i < estimate.lineItems.length; i++) {
      const li = estimate.lineItems[i];
      const lineTotal = Number(li.lineTotal);
      const quantity = Number(li.quantity);
      // Fold markup into the client-facing unit price. lineTotal is stored
      // authoritatively (the header subtotal sums lineTotals), so unit-cost
      // rounding can't drift the invoice total.
      const effectiveUnitCost = quantity > 0 ? lineTotal / quantity : lineTotal;

      await tx.invoiceLineItem.create({
        data: {
          invoiceId: created.id,
          name: li.name,
          description: li.description,
          quantity: quantity > 0 ? quantity : 1,
          unit: li.unit,
          unitCost: effectiveUnitCost,
          lineTotal,
          taxRate: li.taxRate,
          sortOrder: li.sortOrder,
        },
      });
    }

    await tx.activityLogEntry.create({
      data: {
        projectId: estimate.projectId,
        userId,
        action: "INVOICE_CREATED",
        description: `Invoice ${invoiceNumber} created from estimate ${estimate.estimateNumber}`,
      },
    });

    return tx.invoice.findUniqueOrThrow({ where: { id: created.id } });
  });
}

async function verifyProposalOwnership(
  proposalId: string | null | undefined,
  companyId: string,
  projectId: string,
  estimateId?: string | null,
  database: Prisma.TransactionClient = prisma,
) {
  if (!proposalId) return;
  const proposal = await database.proposal.findFirst({
    where: {
      id: proposalId,
      companyId,
      projectId,
      ...(estimateId ? { estimateId } : {}),
    },
    select: { id: true },
  });
  if (!proposal) throw new NotFoundError("Proposal", proposalId);
}

export async function update(
  id: string,
  companyId: string,
  data: UpdateInvoiceInput,
) {
  return prisma.$transaction(async (tx) => {
    const contract = await lockContractForInvoice(tx, id, companyId);
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Invoice" WHERE id = ${id} AND "companyId" = ${companyId} FOR UPDATE
    `;
    if (rows.length === 0) throw new NotFoundError("Invoice", id);
    let existing = await tx.invoice.findUniqueOrThrow({ where: { id } });
    await assertNoActiveCheckout(tx, id);
    if (contract.rootEstimateId && (data.amount_paid !== undefined || data.status === 'paid')) {
      await applyAvailableContractCredits(tx, companyId, contract.rootEstimateId);
      existing = await tx.invoice.findUniqueOrThrow({ where: { id } });
    }
    const headerFields = ['notes', 'proposal_id', 'issued_date', 'due_date', 'payment_instructions', 'currency_code', 'discount_amount'] as const;
    if (existing.status !== 'DRAFT' && headerFields.some(field => data[field] !== undefined))
      throw new ConflictError('The sent invoice and its agreed financial terms are read-only. Create a new invoice for revisions.');
    if ((existing.financialBasisLocked || !existing.creditAmount.isZero()) && ['proposal_id', 'currency_code', 'discount_amount'].some(field => data[field as keyof UpdateInvoiceInput] !== undefined))
      throw new ConflictError('The approved invoice basis and applied contract credits cannot be changed.');
    if (existing.financialBasisLocked && data.status === 'void')
      throw new ConflictError('An approved change-order invoice cannot be voided. Use an approved linked amendment to adjust the contract.');
    if (existing.status !== 'DRAFT' && data.status === 'draft')
      throw new ConflictError('A sent invoice cannot be reopened as a draft.');
    if (existing.status === 'VOID' && (data.status !== undefined && data.status !== 'void' || data.amount_paid !== undefined))
      throw new ConflictError('A void invoice cannot be reopened or paid.');
    if (existing.status === 'DRAFT' && (data.amount_paid !== undefined && data.amount_paid > 0 || data.status === 'paid'))
      throw new ConflictError('Send the invoice before recording a payment.');
    if (data.status === 'void' && (!existing.amountPaid.isZero() || !existing.creditAmount.isZero()))
      throw new ConflictError('Review recorded payments, contract credits and refunds before voiding this invoice.');
    if (
      data.expected_amount_paid !== undefined &&
      !existing.amountPaid.equals(
        new Prisma.Decimal(data.expected_amount_paid).toDecimalPlaces(2),
      )
    ) {
      throw new ConflictError(
        "Invoice payments changed since you opened it. Refresh the invoice before recording this payment.",
      );
    }
    await verifyProposalOwnership(
      data.proposal_id,
      companyId,
      existing.projectId,
      existing.estimateId,
      tx,
    );

    const updateData: Prisma.InvoiceUpdateInput = {};
    if (data.status !== undefined)
      updateData.status = data.status.toUpperCase() as InvoiceStatus;
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.proposal_id !== undefined)
      updateData.proposalId = data.proposal_id;
    if (data.issued_date !== undefined)
      updateData.issuedDate = data.issued_date
        ? new Date(data.issued_date)
        : null;
    if (data.due_date !== undefined)
      updateData.dueDate = data.due_date ? new Date(data.due_date) : null;
    if (data.payment_instructions !== undefined)
      updateData.paymentInstructions = data.payment_instructions;
    if (data.currency_code !== undefined)
      updateData.currencyCode = data.currency_code;

    // Payments and discounts affect the balance, never the previously agreed tax.
    const discountAmount = Number(
      new Prisma.Decimal(
        data.discount_amount !== undefined
          ? (data.discount_amount ?? 0)
          : existing.discountAmount,
      ).toDecimalPlaces(2),
    );
    const totalAmount = computeInvoiceTotals({
      subtotal: Number(existing.subtotal),
      taxAmount: Number(existing.taxAmount),
      discountAmount,
      amountPaid: 0,
    }).totalAmount;
    const amountPaid = Number(
      new Prisma.Decimal(
        data.amount_paid ??
          (data.status === "paid" ? Prisma.Decimal.max(0, new Prisma.Decimal(totalAmount).minus(existing.creditAmount)) : existing.amountPaid),
      ).toDecimalPlaces(2),
    );
    if (new Prisma.Decimal(amountPaid).plus(existing.creditAmount).gt(totalAmount) && amountPaid > Number(existing.amountPaid))
      throw new ValidationError(
        "Recorded payments cannot exceed the invoice total after contract credits",
      );
    const amountDue = computeInvoiceTotals({
      subtotal: Number(existing.subtotal),
      taxAmount: Number(existing.taxAmount),
      discountAmount,
      amountPaid,
      creditAmount: Number(existing.creditAmount),
    }).amountDue;
    const financialChange =
      data.discount_amount !== undefined ||
      data.amount_paid !== undefined ||
      data.status === "paid";
    if (existing.paymentReviewRequired && amountPaid !== Number(existing.amountPaid))
      throw new ConflictError('An owner or administrator must reconcile refunds, credits or disputes before changing recorded payments.');
    if (amountPaid < Number(existing.amountPaid)) {
      const providerReceipts = await tx.invoicePayment.aggregate({ where: { invoiceId: id, method: { in: ['STRIPE', 'STRIPE_REFUND'] } }, _sum: { amount: true } });
      if (new Prisma.Decimal(amountPaid).lt(providerReceipts._sum.amount ?? 0))
        throw new ConflictError('Verified online receipts cannot be reduced by a manual balance correction. Refund through Stripe and wait for verified confirmation.');
    }
    if (existing.status !== 'DRAFT' && existing.status !== 'VOID' && data.status !== 'void' && (amountPaid > 0 || existing.creditAmount.gt(0)))
      updateData.status = amountDue === 0 ? 'PAID' : amountPaid > 0 ? 'PARTIALLY_PAID' : (data.status === 'paid' ? 'SENT' : updateData.status ?? existing.status);
    if (data.status === 'partially_paid' && amountPaid === 0) throw new ConflictError('A partially paid status requires a recorded payment.');
    if (financialChange) {
      updateData.discountAmount = discountAmount;
      updateData.totalAmount = totalAmount;
      updateData.amountPaid = amountPaid;
      updateData.amountDue = amountDue;
      if (data.status !== "void" && existing.status !== "VOID") {
        if (amountPaid > 0 || existing.creditAmount.gt(0) || data.status === "paid") {
          updateData.status = amountDue === 0 ? "PAID" : amountPaid > 0 ? "PARTIALLY_PAID" : (existing.status === 'PAID' || existing.status === 'PARTIALLY_PAID' ? 'SENT' : existing.status);
        } else if (
          existing.status === "PAID" ||
          existing.status === "PARTIALLY_PAID"
        ) {
          updateData.status = "SENT";
        }
      }
    }
    const nextStatus = updateData.status ?? existing.status;
    // Older clients can publish a draft and change its discount in one PATCH.
    if (existing.status === "DRAFT" && nextStatus !== "DRAFT" && nextStatus !== "VOID") {
      await assertScheduleMatchesTotal(tx, id, financialChange ? totalAmount : existing.totalAmount);
    }
    if (nextStatus === 'VOID') updateData.amountDue = 0;
    if (nextStatus === "PAID")
      updateData.paidAt = existing.paidAt ?? new Date();
    else if (data.status !== undefined || financialChange)
      updateData.paidAt = null;
    await recordLegacyBalanceChange(tx, existing, new Prisma.Decimal(amountPaid));
    const updated = await tx.invoice.update({ where: { id }, data: updateData });
    if (contract.rootEstimateId && financialChange) {
      await applyAvailableContractCredits(tx, companyId, contract.rootEstimateId);
      return tx.invoice.findUniqueOrThrow({ where: { id } });
    }
    return updated;
  });
}

export async function send(
  invoiceId: string,
  companyId: string,
  userId: string,
) {
  // Sending emails the client, so it needs the same Pro access as creating an
  // invoice; otherwise an invoice made during a trial is a free email relay.
  await assertCanCreateInvoice(userId);
  const updated = await prisma.$transaction(async (tx) => {
    const contract = await lockContractForInvoice(tx, invoiceId, companyId);
    const rows = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM "Invoice" WHERE id = ${invoiceId} AND "companyId" = ${companyId} FOR UPDATE`;
    if (rows.length === 0) throw new NotFoundError("Invoice", invoiceId);
    let invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
    });
    if (contract.rootEstimateId) {
      await applyAvailableContractCredits(tx, companyId, contract.rootEstimateId);
      invoice = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    }
    if (invoice.status === "PAID" || invoice.status === "VOID")
      throw new ValidationError("Paid or void invoices cannot be sent");
    await assertScheduleMatchesTotal(tx, invoiceId, invoice.totalAmount);
    const result = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        status: invoice.amountDue.isZero() && invoice.creditAmount.gt(0) ? 'PAID' : invoice.status === "PARTIALLY_PAID" ? "PARTIALLY_PAID" : "SENT",
        paidAt: invoice.amountDue.isZero() && invoice.creditAmount.gt(0) ? (invoice.paidAt ?? new Date()) : invoice.paidAt,
        sentAt: new Date(),
      },
    });
    await tx.activityLogEntry.create({
      data: {
        projectId: invoice.projectId,
        userId,
        action: "INVOICE_SENT",
        description: `Invoice ${invoice.invoiceNumber} sent`,
      },
    });
    return result;
  });

  // Send email to client
  const client = await prisma.client.findUnique({
    where: { id: updated.clientId },
  });
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  if (client?.email && company) {
    const { sendInvoiceEmail } = await import("../../lib/email");
    const currency = updated.currencyCode?.toUpperCase() ?? "USD";
    const amount = /^[A-Z]{3}$/.test(currency)
      ? new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(updated.totalAmount))
      : `${currency} ${Number(updated.totalAmount).toFixed(2)}`;
    const { env } = await import("../../config/env");
    const invoicePdf = env.RESEND_API_KEY
      ? {
          filename: `${updated.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`,
          content: await (
            await import("../pdf/pdf.service")
          ).generateInvoicePDF(updated.id, companyId, userId),
        }
      : undefined;
    const invoiceUrl = `${env.PUBLIC_WEB_BASE_URL.replace(/\/$/, "")}/invoice/${encodeURIComponent(updated.shareToken)}`;
    await sendInvoiceEmail(client.email, invoiceUrl, company.name, amount, invoicePdf);
  }

  return updated;
}

export async function remove(id: string, companyId: string) {
  await prisma.$transaction(async tx => {
    await lockContractForInvoice(tx, id, companyId);
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Invoice" WHERE id = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
    if (!rows.length) throw new NotFoundError('Invoice', id);
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { id } });
    await assertNoActiveCheckout(tx, id);
    const receipts = await tx.invoicePayment.count({ where: { invoiceId: id } });
    if (invoice.status !== 'DRAFT' || receipts > 0 || !invoice.amountPaid.isZero() || !invoice.creditAmount.isZero() || invoice.financialBasisLocked)
      throw new ConflictError('Only draft invoices with no payment history can be deleted. Sent invoices and receipts stay in your records.');
    await tx.invoice.delete({ where: { id } });
  });
}
