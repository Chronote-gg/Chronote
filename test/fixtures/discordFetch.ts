import { jest } from "@jest/globals";

export const mockDiscordFetchResponse = (value: {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
}) => {
  global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
    ok: value.ok,
    status: value.status,
    json: value.json ?? (async () => ({})),
    text: value.text ?? (async () => ""),
  } as Response);
};
