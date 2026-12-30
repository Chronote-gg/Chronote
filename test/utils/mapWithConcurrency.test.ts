import { mapWithConcurrency } from "../../src/utils/mapWithConcurrency";

test("failure stops the other workers from picking up new work", async () => {
  const slow = Promise.withResolvers<void>();
  const started: number[] = [];
  const result = mapWithConcurrency([1, 2, 3, 4], 2, async (item) => {
    started.push(item);
    if (item === 2) throw new Error("unavailable");
    await slow.promise;
  });
  await expect(result).rejects.toThrow("unavailable");
  slow.resolve();
  await slow.promise;
  await Promise.resolve();
  expect(started).toEqual([1, 2]);
});

test("rejects an invalid limit and does no work on an empty list", async () => {
  const task = jest.fn(async (value: number) => value);
  await expect(mapWithConcurrency([1], 0, task)).rejects.toThrow(RangeError);
  await expect(mapWithConcurrency([], 4, task)).resolves.toEqual([]);
  expect(task).not.toHaveBeenCalled();
});
