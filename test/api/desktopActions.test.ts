/** @jest-environment node */
import { describe, expect, jest, test } from "@jest/globals";
import {
  useActions,
  guildFixture,
  guild,
  personal,
  fixtureMeeting,
} from "../fixtures/desktopActions";
import * as settings from "../../src/services/askSettings";
import { buildAuthorizeUrl } from "../fixtures/desktopApi";

describe("Explicit in-app permissions", () => {
  const { approve, post, origin } = useActions();
  const permissions = [
    ["ask", "ask:write", "Ask questions"],
    ["sharing", "meeting_shares:write", "sharing"],
    ["corrections", "notes_corrections:write", "corrections"],
  ];
  test.each(permissions)(
    "%s requires its own grant and a scoped Desktop account",
    async (path, scope, description) => {
      const body = { kind: "read", ...personal };
      expect((await post(path, body)).status).toBe(401);
      const defaults = await approve();
      expect((await post(path, body, defaults)).status).toBe(403);
      const old = await approve(
        "meetings:read audio:read personal_meetings:write",
      );
      expect((await post(path, body, old)).status).toBe(403);
      const only = await approve(scope);
      expect((await post(path, body, only)).status).toBe(403);
      const wrong = await approve(
        "meetings:read " +
          (scope === "ask:write" ? "meeting_shares:write" : "ask:write"),
      );
      expect((await post(path, body, wrong)).status).toBe(403);
      const { authorizeUrl } = buildAuthorizeUrl(
        origin(),
        "http://127.0.0.1:49152/auth/callback",
        "meetings:read " + scope,
      );
      expect(await (await fetch(authorizeUrl)).text()).toContain(description);
      const token = await approve("meetings:read " + scope);
      const response = await post(path, { ...body, userId: "other" }, token);
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toMatch(/no-store/);
    },
  );
  test("an exhausted Ask allowance leaves sharing, meeting reads and the audio upload session available", async () => {
    guildFixture();
    fixtureMeeting();
    jest.spyOn(settings, "resolveAskSettings").mockResolvedValue({
      askMembersEnabled: true,
      agentEnabled: true,
      searchEnabled: true,
      askSharingPolicy: "server",
    });
    const token = await approve(
      "meetings:read personal_uploads:write ask:write meeting_shares:write",
    );
    const settingsRequest = () =>
      post("ask", { kind: "settings", serverId: guild.serverId }, token);
    for (let attempt = 0; attempt < 60; attempt++) {
      const response = await settingsRequest();
      expect(response.status).toBe(200);
      await response.text();
    }
    expect((await settingsRequest()).status).toBe(429);
    expect(
      (await post("sharing", { kind: "read", ...personal }, token)).status,
    ).toBe(200);
    expect(
      (await post("meetings", { kind: "detail", ...personal }, token)).status,
    ).toBe(200);
    const session = await post(
      "recordings/session",
      { sources: [{ sourceId: "owner_mic", kind: "owner_mic", label: "Me" }] },
      token,
    );
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      uploadId: expect.any(String),
    });
  });
  test("a read-only client can discover actions without seeing a recipient or proposal", async () => {
    fixtureMeeting(personal, {
      accessGrants: [{ targetType: "user", userId: "123456789" }],
    });
    const token = await approve("meetings:read");
    const info = await (
      await post("meetings", { kind: "detail", ...personal }, token)
    ).json();
    expect(info).toMatchObject({
      actionsAvailable: true,
      notesVersion: 1,
      personalShares: { people: 1, servers: 0 },
    });
    expect(JSON.stringify(info)).not.toContain("123456789");
    expect(info.askLinkAvailable).toBe(false);
    expect(
      (await post("ask", { kind: "list", serverId: guild.serverId }, token))
        .status,
    ).toBe(403);
  });
});
