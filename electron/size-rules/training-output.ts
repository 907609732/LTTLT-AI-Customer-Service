import type { SizeRuleContext } from '../../src/shared/contracts/size-rules'
import { sizeFinalTextReason, type FinalOptions } from './final-text'

/** Verify the returned training text against the captured recommendation after the shop length limit. */
export function applySizeTrainingOutput(
  evidence: SizeRuleContext,
  data: Record<string, unknown>,
  currentReason: string,
  options: FinalOptions = {},
): Record<string, unknown> {
  if (currentReason) throw new Error(currentReason)
  const reply = typeof data.reply === 'string' ? data.reply : ''
  const reason = sizeFinalTextReason(evidence, reply, options)
  if (reason) throw new Error(reason)
  return data
}
