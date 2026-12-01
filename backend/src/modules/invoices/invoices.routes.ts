import { Router, Request, Response, NextFunction } from 'express';
import {
  listHandler,
  getByIdHandler,
  createHandler,
  updateHandler,
  sendHandler,
  deleteHandler,
  exportPDFHandler,
} from './invoices.controller';
import { validate } from '../../middleware/validate.middleware';
import { createInvoiceSchema, updateInvoiceSchema } from './invoices.validators';
import invoiceLineItemNestedRoutes from '../invoice-line-items/invoice-line-items.nested.routes';
import { invoiceFinanceRoutes } from '../invoice-finance/invoice-finance.routes';
import { invoiceCheckoutPrivateRoutes } from '../invoice-checkout/invoice-checkout.routes';
import { outboundEmailDailyLimit } from '../../middleware/rate-limit.middleware';

const router = Router();

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);
}

router.get('/', asyncHandler(listHandler));
router.get('/:id', asyncHandler(getByIdHandler));
router.get('/:id/export', asyncHandler(exportPDFHandler));
router.post('/', validate(createInvoiceSchema), asyncHandler(createHandler));
router.patch('/:id', validate(updateInvoiceSchema), asyncHandler(updateHandler));
router.post('/:id/send', outboundEmailDailyLimit, asyncHandler(sendHandler));
router.delete('/:id', asyncHandler(deleteHandler));

// Nested line items: /v1/invoices/:invoiceId/line-items
router.use('/:invoiceId/line-items', invoiceLineItemNestedRoutes);
router.use('/:invoiceId/finance', invoiceFinanceRoutes);
router.use('/:invoiceId/checkout', invoiceCheckoutPrivateRoutes);

export default router;
