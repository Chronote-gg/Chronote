// Each worker takes the next available item without waiting for slower peers.
// Indexing the results keeps the input order, even across mixed response times.
export async function mapWithConcurrency<Item, Result>(
  items: readonly Item[],
  concurrency: number,
  task: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new RangeError("Concurrency must be a positive integer.");
  const queue = items.entries();
  const results: Result[] = [];
  let failed = false;
  async function worker() {
    try {
      for (const [index, item] of queue) {
        if (failed) return;
        results[index] = await task(item);
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results;
}
