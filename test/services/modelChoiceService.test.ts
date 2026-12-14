import {
  MODEL_SELECTION_DEFAULTS,
  MODEL_SELECTION_OPTIONS,
  MODEL_SELECTION_ROLES,
  isRetiredModel,
  buildModelSelectionKey,
} from "../../src/config/modelChoices";
import {
  resolveGlobalModel,
  resolveGlobalTextModel,
  resolveModelChoicesByRole,
} from "../../src/services/modelChoiceService";
import { getGlobalConfigValues } from "../../src/services/appConfigService";

jest.mock("../../src/services/appConfigService", () => ({
  getGlobalConfigValues: jest.fn(),
}));

describe("modelChoiceService", () => {
  test("retired IDs are unavailable in selectors and role defaults", () => {
    for (const role of MODEL_SELECTION_ROLES) {
      expect(isRetiredModel(role, MODEL_SELECTION_DEFAULTS[role])).toBe(false);
      expect(
        MODEL_SELECTION_OPTIONS[role].filter((model) =>
          isRetiredModel(role, model),
        ),
      ).toEqual([]);
    }
    for (const family of ["gpt-5", "gpt-5-mini", "gpt-5-nano"]) {
      expect(isRetiredModel("notes", family)).toBe(true);
      expect(isRetiredModel("notes", `${family}-2025-08-07`)).toBe(true);
    }
  });

  test("reads the selected global model and parameters without validating unrelated settings", async () => {
    const signal = new AbortController().signal;
    jest.mocked(getGlobalConfigValues).mockResolvedValueOnce({
      "models.notes": "gpt-5.6-sol",
      "modelParams.notes.reasoningEffort": "medium",
      "modelParams.notes.temperature": "0.7",
      "models.ask": "invalid",
    });
    await expect(
      resolveGlobalTextModel("notes", signal),
    ).resolves.toMatchObject({
      model: "gpt-5.6-sol",
      params: { reasoningEffort: "medium", temperature: 0.7 },
    });
    expect(getGlobalConfigValues).toHaveBeenCalledWith({ signal });
  });

  test("personal transcription uses the role default for a retired global model", async () => {
    jest.mocked(getGlobalConfigValues).mockResolvedValueOnce({
      "models.transcription": "gpt-4o-transcribe",
      "models.ask": "invalid",
    });
    await expect(resolveGlobalModel("transcription")).resolves.toBe(
      MODEL_SELECTION_DEFAULTS.transcription,
    );
  });

  test("falls back per upload setting when a selected global value is invalid", async () => {
    jest.mocked(getGlobalConfigValues).mockResolvedValueOnce({
      "models.notes": "model-missing-from-this-release",
      "modelParams.notes.reasoningEffort": "high",
      "modelParams.notes.temperature": "invalid",
    });
    await expect(resolveGlobalTextModel("notes")).resolves.toMatchObject({
      model: MODEL_SELECTION_DEFAULTS.notes,
      params: { reasoningEffort: "high", temperature: 0 },
    });
  });

  test("propagates cancellation from a global profile read", async () => {
    const controller = new AbortController();
    controller.abort();
    jest
      .mocked(getGlobalConfigValues)
      .mockRejectedValueOnce(controller.signal.reason);
    await expect(
      resolveGlobalTextModel("meetingSummary", controller.signal),
    ).rejects.toBe(controller.signal.reason);
  });

  test("resolves defaults when snapshot values are missing", () => {
    const snapshot = {
      values: {},
      experimentalEnabled: false,
      missingRequired: [],
    };
    const resolved = resolveModelChoicesByRole(snapshot);
    expect(resolved.notes).toBe(MODEL_SELECTION_DEFAULTS.notes);
    expect(resolved.transcription).toBe(MODEL_SELECTION_DEFAULTS.transcription);
    expect(resolved.notes).toBe("gpt-6.2-sol");
    expect(resolved.ask).toBe("gpt-6.1-terra");
    expect(resolved.liveVoiceGate).toBe("gpt-6-luna");
    expect(resolved.imageCaption).toBe("gpt-6-luna");
  });

  test("offers each GPT-5.6 target on its rollout roles", () => {
    expect(MODEL_SELECTION_OPTIONS.notes).toContain("gpt-5.6-sol");
    expect(MODEL_SELECTION_OPTIONS.ask).toContain("gpt-5.6-terra");
    expect(MODEL_SELECTION_OPTIONS.liveVoiceGate).toContain("gpt-5.6-luna");
    expect(MODEL_SELECTION_OPTIONS.imageCaption).toContain("gpt-5.6-luna");
  });

  test("resolves explicit GPT-5.6 rollout overrides", () => {
    const values = {
      notes: "gpt-5.6-sol",
      ask: "gpt-5.6-terra",
      liveVoiceGate: "gpt-5.6-luna",
      imageCaption: "gpt-5.6-luna",
    } as const;
    const snapshot = {
      values: Object.fromEntries(
        Object.entries(values).map(([role, value]) => {
          const key = buildModelSelectionKey(role as keyof typeof values);
          return [key, { key, value, source: "appconfig" as const }];
        }),
      ),
      experimentalEnabled: false,
      missingRequired: [],
    };

    expect(resolveModelChoicesByRole(snapshot)).toMatchObject(values);
  });
});
