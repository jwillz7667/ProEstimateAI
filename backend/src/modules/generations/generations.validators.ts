import { z } from 'zod';
import { deviceDraftSchema } from '../../lib/device-draft';

export const createGenerationSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, 'Prompt is required')
    .max(2000, 'Prompt must not exceed 2000 characters'),
  materials: z.array(z.object({
    name: z.string().trim().min(1).max(250),
    category: z.string().max(100).optional(),
    quantity: z.number().finite().optional(),
    unit: z.string().max(50).optional(),
  })).max(100).optional(),
  device_draft: deviceDraftSchema.optional(),
  allow_cloud_text: z.boolean().optional(),
  // Older clients can send true from a saved preference. Only a new,
  // per-action UUID paired with an explicit true authorizes a paid render.
  generate_preview: z.boolean().optional(),
  preview_request_id: z.string().uuid().optional(),
  image_only: z.boolean().optional(),
}).refine(data => !data.preview_request_id || data.generate_preview === true,
  { path: ['preview_request_id'], message: 'A preview requires explicit confirmation.' })
  .refine(data => !data.image_only || (data.preview_request_id && !data.device_draft),
    { path: ['image_only'], message: 'An image-only request needs a confirmed preview and no estimate.' });

// The new app never posts a device result to an older endpoint which could
// strip it and call a paid model. Treat incomplete routing as an error.
export const requestedGenerationSchema = createGenerationSchema
  .refine(data => Boolean(data.generate_preview) === Boolean(data.preview_request_id),
    { path: ['preview_request_id'], message: 'Missing preview confirmation.' })
  .refine(data => data.image_only ? !data.allow_cloud_text
    : Boolean(data.device_draft) !== Boolean(data.allow_cloud_text),
    { path: ['allow_cloud_text'], message: 'Choose one estimate source.' });

export type CreateGenerationInput = z.infer<typeof createGenerationSchema>;
