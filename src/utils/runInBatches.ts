export const runInBatches = async <Item, Result>(
  items: Item[],
  batchSize: number,
  task: (item: Item) => Promise<Result>,
) => {
  const results: Result[] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    results.push(
      ...(await Promise.all(items.slice(index, index + batchSize).map(task))),
    );
  }
  return results;
};
