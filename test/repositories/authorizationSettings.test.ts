/** @jest-environment node */
import { marshall } from "@aws-sdk/util-dynamodb";
import { listConfigOverrides } from "../../src/repositories/guildSettingsStorage";
import { CONFIG_KEYS } from "../../src/config/keys";

const mockSend = jest.fn();
jest.mock("../../src/repositories/dynamoClient", () => ({
  dynamoDbClient: { send: (...args: unknown[]) => mockSend(...args) },
  tableName: () => "test-config",
}));
const scopeId = "server#settings";
const key = marshall({ scopeId, configKey: "first" });
const row = {
  scopeId,
  configKey: CONFIG_KEYS.meetings.sharingPolicy,
  value: "off",
  updatedAt: "2026-12-01T00:00:00Z",
  updatedBy: "manager",
};
beforeEach(() => mockSend.mockReset());
test("authorization reads every server settings page consistently, even after an empty page", async () => {
  mockSend
    .mockResolvedValueOnce({ Items: [], LastEvaluatedKey: key })
    .mockResolvedValueOnce({ Items: [marshall(row)] });
  await expect(listConfigOverrides(scopeId)).resolves.toEqual([row]);
  expect(mockSend).toHaveBeenCalledTimes(2);
  for (const [command] of mockSend.mock.calls)
    expect(command.input.ConsistentRead).toBe(true);
  expect(mockSend.mock.calls[1][0].input.ExclusiveStartKey).toEqual(key);
});
test("a failed continuation cannot turn a partial settings response into defaults", async () => {
  mockSend
    .mockResolvedValueOnce({ LastEvaluatedKey: key })
    .mockRejectedValueOnce(new Error("unavailable"));
  await expect(listConfigOverrides(scopeId)).rejects.toThrow("unavailable");
});
