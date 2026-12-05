/** Finish every cleanup even after a resource fails, then surface all failures. */
export async function cleanupCoreResources(
  resources: (() => unknown | Promise<unknown>)[],
): Promise<void> {
  const errors: unknown[] = []
  for (const dispose of resources.splice(0)) {
    try {
      await dispose()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Test resource cleanup failed')
}
