/** The worker identifies the message that triggered this reply before merging history. */
export function currentBuyerMessage(context: unknown): string | undefined {
  if (!context || typeof context !== 'object' || Reflect.get(context, 'purpose') !== 'reply') return
  const text = Reflect.get(context, 'buyerMessage')
  return typeof text === 'string' && text.trim() ? text.trim() : undefined
}
