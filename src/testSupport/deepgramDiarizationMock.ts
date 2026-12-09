import { jest } from "@jest/globals";
import type { DiarizationResult } from "../services/deepgramDiarizationService";

/**
 * Stand-in for `jest.mock("../deepgramDiarizationService")` that keeps the
 * pure turn and clock helpers real and replaces only the provider call and the
 * flag. Load it in the factory with `jest.requireActual`, which shares this
 * instance with the test's own import.
 */
export const mockRequestDiarization =
  jest.fn<
    (input: {
      audioPath: string;
      signal?: AbortSignal;
    }) => Promise<DiarizationResult>
  >();
export const mockIsDesktopDiarizationEnabled =
  jest.fn<() => Promise<boolean>>();

export const deepgramDiarizationModuleMock = () => ({
  ...jest.requireActual<
    typeof import("../services/deepgramDiarizationService")
  >("../services/deepgramDiarizationService"),
  requestDiarization: mockRequestDiarization,
  isDesktopDiarizationEnabled: mockIsDesktopDiarizationEnabled,
});
