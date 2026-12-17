/** @jest-environment node */
import {
  watchGuildAccess,
  invalidateGuildAccess,
} from "../../src/services/guildAccessWatch";

test("rechecks a stream after invalidation and at a bounded interval", async () => {
  let time = 5000;
  const verify = jest.fn(async () => true);
  const watch = watchGuildAccess("server", verify, () => time);
  try {
    expect(await watch.allowed()).toBe(true);
    time += 29_999;
    invalidateGuildAccess("different");
    expect(await watch.allowed()).toBe(true);
    expect(verify).toHaveBeenCalledTimes(1);
    time += 1;
    expect(await watch.allowed()).toBe(true);
    expect(verify).toHaveBeenCalledTimes(2);
    invalidateGuildAccess("server");
    verify.mockResolvedValueOnce(false);
    expect(await watch.allowed()).toBe(false);
  } finally {
    watch.close();
  }
});
test("does not deliver on stale verification, failure or disconnect", async () => {
  const verify = jest.fn(async () => true);
  const watch = watchGuildAccess("server", verify);
  const pending = watch.allowed();
  invalidateGuildAccess("server");
  expect(await pending).toBe(false);
  verify.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await watch.allowed()).toBe(false);
  watch.close();
  expect(await watch.allowed()).toBe(false);
  expect(verify).toHaveBeenCalledTimes(2);
});
