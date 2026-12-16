import { marshall } from "@aws-sdk/util-dynamodb";
import { mockTokenStoreDynamo } from "../fixtures/tokenStoreDynamo";

const sendMock = mockTokenStoreDynamo();

function correctionRecord(expiresAtMs: number) {
  return {
    guildId: "guild-1",
    meetingId: "channel-1#2025-01-01T00:00:00.000Z",
    expiresAtMs,
    notesVersion: 1,
    requesterId: "user-1",
    newNotes: "New notes",
    suggestion: {
      userId: "user-1",
      text: "Fix it",
      createdAt: new Date().toISOString(),
    },
  };
}

function mockCorrectionItem(token: string, data: string) {
  const item = {
    sid: `notesCorrection#${token}`,
    kind: "notesCorrectionToken",
    data,
    expiresAt: Math.floor((Date.now() + 60_000) / 1000),
  };
  sendMock.mockResolvedValueOnce({ Item: marshall(item) });
}

describe("notesCorrectionTokenStore dynamo parsing", () => {
  const originalMockMode = process.env.MOCK_MODE;

  const loadStore = async () => {
    jest.resetModules();
    sendMock.mockReset();
    process.env.MOCK_MODE = "false";
    const { createNotesCorrectionTokenStore } =
      await import("../../src/services/notesCorrectionTokenStore");
    return createNotesCorrectionTokenStore({ maxPending: 200 });
  };

  afterAll(() => {
    process.env.MOCK_MODE = originalMockMode;
  });

  test.each([
    { name: "corrupt JSON", token: "token-1", data: () => "{not json" },
    { name: "JSON that parses to null", token: "token-2", data: () => "null" },
    {
      name: "wrong-shape JSON",
      token: "token-3",
      data: () => JSON.stringify({ guildId: "guild-1" }),
    },
    {
      name: "expired record",
      token: "token-4",
      data: () => JSON.stringify(correctionRecord(Date.now() - 1)),
    },
    {
      name: "invalid nested suggestion",
      token: "token-5",
      data: () =>
        JSON.stringify({
          ...correctionRecord(Date.now() + 60_000),
          suggestion: { userId: "user-1", text: "Fix it" },
        }),
    },
  ])("$name returns null and deletes item", async ({ token, data }) => {
    const store = await loadStore();
    mockCorrectionItem(token, data());
    sendMock.mockResolvedValueOnce({});

    await expect(store.get(token)).resolves.toBeNull();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[1][0].constructor.name).toBe(
      "DeleteItemCommand",
    );
    expect(sendMock.mock.calls[1][0].input.Key).toEqual(
      marshall({ sid: `notesCorrection#${token}` }),
    );
  });

  test("returns an unexpired correction with its optional fields intact", async () => {
    const store = await loadStore();
    const record = {
      ...correctionRecord(Date.now() + 60_000),
      correctionId: "correction-1",
      notesDiff: "+ Revised",
      transcriptExcerpt: "Excerpt",
    };
    mockCorrectionItem("valid", JSON.stringify(record));

    await expect(store.get("valid")).resolves.toEqual(record);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
