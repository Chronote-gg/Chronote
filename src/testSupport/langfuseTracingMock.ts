import { jest } from "@jest/globals";

/**
 * Module stand-ins for `jest.mock("@langfuse/tracing")` and
 * `jest.mock("../langfuseClient")`. Load them inside the factory with
 * `jest.requireActual`, which shares this instance with the test's own import,
 * so the test can assert on the same observation mocks the code under test got.
 */
export const mockObservationUpdate = jest.fn();
export const mockObservationEnd = jest.fn();

export const langfuseTracingModuleMock = {
  startObservation: jest.fn(() => ({
    update: mockObservationUpdate,
    end: mockObservationEnd,
  })),
};

export const langfuseClientModuleMock = {
  isLangfuseTracingEnabled: jest.fn(() => true),
};
