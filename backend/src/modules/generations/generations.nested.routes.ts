import { Router, Request, Response, NextFunction } from 'express';
import { listByProjectHandler, createHandler } from './generations.controller';
import { validate } from '../../middleware/validate.middleware';
import { createGenerationSchema, requestedGenerationSchema } from './generations.validators';
import { aiPreviewDailyLimit } from '../../middleware/rate-limit.middleware';

const router = Router({ mergeParams: true });

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);
}

// GET /projects/:projectId/generations - list generations for a project
router.get('/', asyncHandler(listByProjectHandler));

// POST /projects/:projectId/generations - create a generation (with entitlement check)
router.post('/', validate(createGenerationSchema), aiPreviewDailyLimit, asyncHandler(createHandler));

// Opt-in client protocol shares the same authenticated gate and rate budget.
router.post('/request', validate(requestedGenerationSchema), aiPreviewDailyLimit, asyncHandler(createHandler));

export default router;
