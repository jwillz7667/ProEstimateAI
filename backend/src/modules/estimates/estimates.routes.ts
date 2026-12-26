import { Router, Request, Response, NextFunction } from 'express';
import {
  listHandler,
  getByIdHandler,
  createHandler,
  updateHandler,
  deleteHandler,
  generateHandler,
  reviseHandler,
} from './estimates.controller';
import { validate } from '../../middleware/validate.middleware';
import {
  createEstimateSchema,
  generateEstimateSchema,
  requestedEstimateSchema,
  updateEstimateSchema,
  reviseEstimateSchema,
} from './estimates.validators';
import { convertFromEstimateHandler } from '../invoices/invoices.controller';
import { convertEstimateToInvoiceSchema } from '../invoices/invoices.validators';
import estimateLineItemNestedRoutes from '../estimate-line-items/estimate-line-items.nested.routes';
import estimateExportsNestedRoutes from '../estimate-exports/estimate-exports.nested.routes';
import { aiEstimateDailyLimit } from '../../middleware/rate-limit.middleware';

const router = Router();

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);
}

router.get('/', asyncHandler(listHandler));
// `POST /v1/estimates/generate` must appear before `:id` to avoid the id
// param swallowing the literal "generate" path segment.
router.post('/generate', validate(generateEstimateSchema), aiEstimateDailyLimit, asyncHandler(generateHandler));
router.post('/generate/draft', validate(requestedEstimateSchema), aiEstimateDailyLimit, asyncHandler(generateHandler));
router.get('/:id', asyncHandler(getByIdHandler));
router.post('/', validate(createEstimateSchema), asyncHandler(createHandler));
router.patch('/:id', validate(updateEstimateSchema), asyncHandler(updateHandler));
router.delete('/:id', asyncHandler(deleteHandler));
router.post('/:id/revise', validate(reviseEstimateSchema), asyncHandler(reviseHandler));

// Convert an estimate into a DRAFT invoice (Pro-gated). Distinct second path
// segment from the nested routers below, so no ordering conflict.
router.post(
  '/:id/convert-to-invoice',
  validate(convertEstimateToInvoiceSchema),
  asyncHandler(convertFromEstimateHandler),
);

// Nested line items: /v1/estimates/:estimateId/line-items
router.use('/:estimateId/line-items', estimateLineItemNestedRoutes);

// Nested PDF exports: /v1/estimates/:estimateId/exports
router.use('/:estimateId/exports', estimateExportsNestedRoutes);

export default router;
