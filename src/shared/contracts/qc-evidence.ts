import { z } from 'zod'
import { replyProductSchema } from './review'

export const qcEvidenceSchema = z.object({
  traceId: z.string().min(1),
  product: replyProductSchema.optional(),
  citations: z.array(
    z.object({
      entryId: z.string(),
      version: z.number().int(),
      question: z.string(),
      answer: z.string(),
    }),
  ),
})
export type QcEvidence = z.infer<typeof qcEvidenceSchema>
