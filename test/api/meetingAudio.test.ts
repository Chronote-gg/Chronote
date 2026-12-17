/** @jest-environment node */
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";
import { registerMeetingAudio } from "../../src/api/meetingAudio";
import {
  getMockStore,
  resetMockStore,
  getMockUser,
} from "../../src/repositories/mockStore";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";

let signedIn = true;
jest.mock("../../src/trpc/context", () => ({
  createContext: () => ({ user: signedIn ? getMockUser() : null }),
}));
jest.mock("../../src/services/meetingAccessService", () => ({
  checkUserMeetingAccess: jest.fn(),
}));
jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  resolveMeetingArtifactAccess: jest.fn(),
}));
const check = jest.mocked(checkUserMeetingAccess);
const artifacts = jest.mocked(resolveMeetingArtifactAccess);
let server: Server;
let url: string;
beforeAll(async () => {
  const app = express();
  registerMeetingAudio(app);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
});
beforeEach(() => {
  resetMockStore();
  jest.clearAllMocks();
  signedIn = true;
  const store = getMockStore();
  const guildId = store.userGuilds[0].id;
  const meeting = store.meetingHistoryByGuild.get(guildId)![0];
  meeting.audioS3Key = "internal-recording";
  store.objectsByKey.set(meeting.audioS3Key, Buffer.from("0123456789"));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing test listener");
  url =
    "http://127.0.0.1:" +
    address.port +
    "/api/meetings/" +
    guildId +
    "/" +
    encodeURIComponent(meeting.channelId_timestamp) +
    "/audio";
  check.mockResolvedValue({
    allowed: true,
    via: "meeting_role",
    scope: "meeting",
  });
  artifacts.mockResolvedValue({
    audioAccessEnabled: true,
    transcriptAccessEnabled: false,
  });
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
const range = (value: string) =>
  fetch(url, { headers: { Range: "bytes=" + value } });
test("rejects the next media range after removal", async () => {
  const ok = await range("2-5");
  expect(ok.status).toBe(206);
  expect(ok.headers.get("content-range")).toBe("bytes 2-5/10");
  expect(ok.headers.get("cache-control")).toContain("no-store");
  expect(ok.headers.get("location")).toBeNull();
  expect(await ok.text()).toBe("2345");
  expect(check).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "direct" }),
  );
  check.mockResolvedValue({ allowed: false, missing: [] });
  expect((await range("6-")).status).toBe(404);
});
test("supports full and suffix reads and keeps range metadata behind authorization", async () => {
  expect(await (await fetch(url)).text()).toBe("0123456789");
  expect(await (await range("-3")).text()).toBe("789");
  expect((await range("1-2,4-6")).status).toBe(416);
  expect((await range("26-27")).headers.get("content-range")).toBe(
    "bytes */10",
  );
  signedIn = false;
  expect((await range("26-27")).status).toBe(401);
});
test("audio opt-out, unknown permissions, and absent media expose no bytes", async () => {
  artifacts.mockResolvedValueOnce({
    audioAccessEnabled: false,
    transcriptAccessEnabled: true,
  });
  expect((await fetch(url)).status).toBe(404);
  check.mockResolvedValueOnce({ allowed: null, missing: [] });
  expect((await fetch(url)).status).toBe(503);
  getMockStore().objectsByKey.clear();
  expect((await fetch(url)).status).toBe(404);
});
