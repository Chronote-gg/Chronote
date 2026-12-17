import { afterEach, beforeEach, jest } from "@jest/globals";
import { resetMockStore } from "../../src/repositories/mockStore";

export function useMockStoreClock(start: string) {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    resetMockStore();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
}
