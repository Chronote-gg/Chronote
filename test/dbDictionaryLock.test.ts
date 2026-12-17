import { marshall } from "@aws-sdk/util-dynamodb";
import type { DictionaryEntry } from "../src/types/db";

const sendMock = jest.fn();

jest.mock("@aws-sdk/client-dynamodb", () => {
  class DictionaryCommand {
    constructor(readonly input: unknown) {}
  }

  class GetItemCommand extends DictionaryCommand {}
  class PutItemCommand extends DictionaryCommand {}
  class DeleteItemCommand extends DictionaryCommand {}
  class QueryCommand extends DictionaryCommand {}
  class ScanCommand extends DictionaryCommand {}
  class UpdateItemCommand extends DictionaryCommand {}

  class DynamoDBClient {
    send = sendMock;
  }

  return {
    DynamoDBClient,
    GetItemCommand,
    PutItemCommand,
    DeleteItemCommand,
    QueryCommand,
    ScanCommand,
    UpdateItemCommand,
  };
});

const conditionalFailure = () => ({
  name: "ConditionalCheckFailedException",
});

const entry: DictionaryEntry = {
  guildId: "guild-1",
  termKey: "apollo",
  term: "Apollo",
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "user-1",
  updatedAt: "2026-01-01T00:00:00.000Z",
  updatedBy: "user-1",
};

function mockLockAndRevision(revision: number) {
  return sendMock.mockResolvedValueOnce({}).mockResolvedValueOnce({
    Item: marshall({ sid: "dictionaryRevision#guild-1", revision }),
  });
}

function mockRenewedLock(revision: number) {
  return mockLockAndRevision(revision).mockResolvedValueOnce({});
}

function mockExhaustedReadback(mutationError: Error) {
  mockRenewedLock(0)
    .mockRejectedValueOnce(mutationError)
    .mockRejectedValueOnce(new Error("read 1 failed"))
    .mockRejectedValueOnce(new Error("read 2 failed"))
    .mockRejectedValueOnce(new Error("read 3 failed"));
}

function mockRevisionAdvanceAndRelease() {
  sendMock.mockResolvedValueOnce({}).mockResolvedValueOnce({});
}

function revisionWrites() {
  return sendMock.mock.calls.filter(
    ([command]) =>
      command.input.UpdateExpression === "SET #revision = :nextRevision",
  );
}

describe("dictionary write lock", () => {
  beforeEach(() => {
    sendMock.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("does not put an entry after ownership is lost before commit", async () => {
    mockLockAndRevision(0)
      .mockRejectedValueOnce(conditionalFailure())
      .mockResolvedValueOnce({});
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).resolves.toBe(false);

    expect(
      sendMock.mock.calls.map(([command]) => command.constructor.name),
    ).not.toContain("PutItemCommand");
  });

  test("does not advance the revision when a conditional put is rejected", async () => {
    mockRenewedLock(4)
      .mockRejectedValueOnce(conditionalFailure())
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 4)).resolves.toBe(false);

    expect(revisionWrites()).toHaveLength(0);
  });

  test("reconciles an ambiguous revision response after persisting an entry", async () => {
    mockRenewedLock(0)
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce({
        Item: marshall({ sid: "dictionaryRevision#guild-1", revision: 1 }),
      })
      .mockResolvedValueOnce({});
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).resolves.toBe(true);

    expect(
      sendMock.mock.calls.map(([command]) => command.constructor.name),
    ).toContain("PutItemCommand");
  });

  test.each([
    {
      name: "reconciles an ambiguous put response when the entry was persisted",
      putError: () => new Error("put response lost"),
    },
    {
      name: "reconciles a conditional retry failure when the first put persisted",
      putError: conditionalFailure,
    },
  ])("$name", async ({ putError }) => {
    mockRenewedLock(0)
      .mockRejectedValueOnce(putError())
      .mockResolvedValueOnce({ Item: marshall(entry) });
    mockRevisionAdvanceAndRelease();
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).resolves.toBe(true);

    expect(revisionWrites()).toHaveLength(1);
  });

  test("retries a transient ambiguous put readback before reconciling", async () => {
    mockRenewedLock(0)
      .mockRejectedValueOnce(conditionalFailure())
      .mockRejectedValueOnce(new Error("read temporarily unavailable"))
      .mockResolvedValueOnce({ Item: marshall(entry) });
    mockRevisionAdvanceAndRelease();
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).resolves.toBe(true);

    expect(
      sendMock.mock.calls.filter(
        ([command]) => command.constructor.name === "GetItemCommand",
      ),
    ).toHaveLength(3);
  });

  test("advances the revision when every ambiguous put readback fails", async () => {
    const putError = new Error("put outcome unknown");
    mockExhaustedReadback(putError);
    mockRevisionAdvanceAndRelease();
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).rejects.toBe(putError);

    expect(revisionWrites()).toHaveLength(1);
  });

  test("does not advance the revision when an ambiguous put did not land", async () => {
    const putError = new Error("put failed before commit");
    mockRenewedLock(0)
      .mockRejectedValueOnce(putError)
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});
    const { writeDictionaryEntry } = await import("../src/db");

    await expect(writeDictionaryEntry(entry, null, 0)).rejects.toBe(putError);

    expect(revisionWrites()).toHaveLength(0);
  });

  test("reconciles an ambiguous delete response when the entry was removed", async () => {
    mockRenewedLock(0)
      .mockRejectedValueOnce(new Error("delete response lost"))
      .mockResolvedValueOnce({});
    mockRevisionAdvanceAndRelease();
    const { deleteDictionaryEntry } = await import("../src/db");

    await expect(
      deleteDictionaryEntry("guild-1", entry.termKey),
    ).resolves.toBeUndefined();

    expect(revisionWrites()).toHaveLength(1);
  });

  test("retries a transient ambiguous delete readback before reconciling", async () => {
    mockRenewedLock(0)
      .mockRejectedValueOnce(new Error("delete response lost"))
      .mockRejectedValueOnce(new Error("read temporarily unavailable"))
      .mockResolvedValueOnce({});
    mockRevisionAdvanceAndRelease();
    const { deleteDictionaryEntry } = await import("../src/db");

    await expect(
      deleteDictionaryEntry("guild-1", entry.termKey),
    ).resolves.toBeUndefined();

    expect(
      sendMock.mock.calls.filter(
        ([command]) => command.constructor.name === "GetItemCommand",
      ),
    ).toHaveLength(3);
  });

  test("advances the revision when every ambiguous delete readback fails", async () => {
    const deleteError = new Error("delete outcome unknown");
    mockExhaustedReadback(deleteError);
    mockRevisionAdvanceAndRelease();
    const { deleteDictionaryEntry } = await import("../src/db");

    await expect(deleteDictionaryEntry("guild-1", entry.termKey)).rejects.toBe(
      deleteError,
    );

    expect(revisionWrites()).toHaveLength(1);
  });

  test("does not advance the revision when an ambiguous delete did not land", async () => {
    const deleteError = new Error("delete failed before commit");
    mockRenewedLock(0)
      .mockRejectedValueOnce(deleteError)
      .mockResolvedValueOnce({ Item: marshall(entry) })
      .mockResolvedValueOnce({});
    const { deleteDictionaryEntry } = await import("../src/db");

    await expect(deleteDictionaryEntry("guild-1", entry.termKey)).rejects.toBe(
      deleteError,
    );

    expect(revisionWrites()).toHaveLength(0);
  });

  test("clears a populated dictionary under one lock and revision advance", async () => {
    mockRenewedLock(2)
      .mockResolvedValueOnce({
        Items: [
          marshall(entry),
          marshall({ ...entry, termKey: "ares", term: "Ares" }),
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});
    mockRevisionAdvanceAndRelease();
    const { clearDictionaryEntries } = await import("../src/db");

    await expect(clearDictionaryEntries("guild-1")).resolves.toBeUndefined();

    const commandNames = sendMock.mock.calls.map(
      ([command]) => command.constructor.name,
    );
    expect(
      commandNames.filter((name) => name === "DeleteItemCommand"),
    ).toHaveLength(2);
    expect(revisionWrites()).toHaveLength(1);
  });

  test("reconciles an ambiguous first delete while clearing entries", async () => {
    mockRenewedLock(2)
      .mockResolvedValueOnce({ Items: [marshall(entry)] })
      .mockRejectedValueOnce(new Error("delete response lost"))
      .mockResolvedValueOnce({});
    mockRevisionAdvanceAndRelease();
    const { clearDictionaryEntries } = await import("../src/db");

    await expect(clearDictionaryEntries("guild-1")).resolves.toBeUndefined();

    expect(revisionWrites()).toHaveLength(1);
  });

  test("treats release failures as best effort", async () => {
    sendMock.mockRejectedValueOnce(new Error("temporary network failure"));
    const warning = jest.spyOn(console, "warn").mockImplementation();
    const { releaseDictionaryLock } = await import("../src/db");

    await expect(
      releaseDictionaryLock("guild-1", "lock-token"),
    ).resolves.toBeUndefined();
    expect(warning).toHaveBeenCalledWith(
      "Failed releasing dictionary lock; lease will expire",
      expect.objectContaining({
        guildId: "guild-1",
        error: expect.any(Error),
      }),
    );
  });
});
