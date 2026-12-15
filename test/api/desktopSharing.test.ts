/** @jest-environment node */
import { describe, expect, jest, test } from "@jest/globals";
import {
  useAction,
  guildFixture,
  guild,
  personal,
  accountId,
  fixtureMeeting,
} from "../fixtures/desktopActions";
import * as permissions from "../../src/services/discordPermissionsService";
import * as access from "../../src/services/guildAccessService";
import * as policy from "../../src/services/meetingShareManagement";
import { getMeetingHistoryRepository } from "../../src/repositories/meetingHistoryRepository";
import { getMeetingShareRepository } from "../../src/repositories/meetingShareRepository";
import { meetingGrantUpdate } from "../../src/repositories/meetingGrantStorage";
import { setMeetingShareVisibilityService } from "../../src/services/meetingShareService";

describe("Desktop sharing", () => {
  const share = useAction("sharing", "meeting_shares:write");
  const read = { kind: "read", ...personal };
  const key = { guildId: personal.serverId, channelId_timestamp: personal.id };
  const links = {
    ...guild,
    kind: "visibility",
    accessVersion: 0,
    expectedShareId: null,
    visibility: "server",
    acknowledgePublic: false,
  };
  const readLink = { kind: "read", ...guild };
  function server(meetingSharingPolicy: policy.MeetingSharePolicy = "public") {
    guildFixture();
    return jest
      .spyOn(policy, "resolveMeetingSharePolicy")
      .mockResolvedValue({ meetingSharingPolicy });
  }
  test("preserves existing roles and attribution, deduplicates new recipients and removes both lists", async () => {
    const original = {
      targetType: "user",
      userId: "123456",
      role: "editor",
      sharedByUserId: "original",
    } as const;
    fixtureMeeting(personal, { accessGrants: [original] });
    const { revision } = await (await share(read)).json();
    const grants = {
      ...personal,
      kind: "grants",
      revision,
      userIds: ["123456", "234567", "234567"],
      guildIds: ["345678", "345678"],
    };
    const result = await (await share(grants)).json();
    expect(result).toEqual({
      kind: "personal",
      revision: expect.any(String),
      userIds: ["123456", "234567"],
      guildIds: ["345678"],
    });
    const saved = await getMeetingHistoryRepository().get(
      key.guildId,
      key.channelId_timestamp,
    );
    expect(saved?.accessGrants).toEqual([
      original,
      expect.objectContaining({ role: "viewer", sharedByUserId: accountId }),
      expect.objectContaining({ targetType: "guild", guildId: "345678" }),
    ]);
    expect((await share(grants)).status).toBe(409);
    const cleared = await share({
      ...grants,
      revision: result.revision,
      userIds: [],
      guildIds: [],
    });
    expect(await cleared.json()).toMatchObject({ userIds: [], guildIds: [] });
  });
  test("checks the stored grant list atomically including missing and empty values", async () => {
    fixtureMeeting();
    const repo = getMeetingHistoryRepository();
    const update = { ...key, accessGrants: [], expectedGrants: null };
    expect(await repo.updateAccessGrants(update)).toBe(true);
    expect(await repo.updateAccessGrants(update)).toBe(false);
    const absent = meetingGrantUpdate("meetings", update);
    expect(absent.ConditionExpression).toContain(
      "attribute_not_exists(#accessGrants)",
    );
    expect(absent.ExpressionAttributeValues).not.toHaveProperty(":expected");
    const existing = meetingGrantUpdate("meetings", {
      ...update,
      expectedGrants: [],
    });
    expect(existing.ConditionExpression).toContain("#accessGrants = :expected");
    expect(existing.ExpressionAttributeValues?.[":expected"]).toEqual({
      L: [],
    });
    expect(
      meetingGrantUpdate("meetings", { ...key, accessGrants: [] })
        .ConditionExpression,
    ).toBe("attribute_exists(#channelIdTimestamp)");
  });
  test("the grant comparison rejects a concurrent role change even when the recipients match", async () => {
    const userId = "123456";
    const before = { targetType: "user", userId, role: "viewer" } as const;
    const editor = { ...before, role: "editor" } as const;
    fixtureMeeting(personal, { accessGrants: [editor] });
    const repo = getMeetingHistoryRepository();
    const change = { ...key, accessGrants: [] };
    expect(
      await repo.updateAccessGrants({ ...change, expectedGrants: [before] }),
    ).toBe(false);
    expect(
      (await repo.get(key.guildId, key.channelId_timestamp))?.accessGrants,
    ).toEqual([editor]);
    expect(
      await repo.updateAccessGrants({
        ...change,
        expectedGrants: structuredClone([editor]),
      }),
    ).toBe(true);
  });
  test("a personal link request and a server recipient list can never change the wrong audience", async () => {
    server();
    fixtureMeeting();
    const grants = {
      kind: "grants",
      ...guild,
      revision: "test",
      userIds: ["123456"],
      guildIds: [],
    };
    expect((await share(grants)).status).toBe(400);
    expect((await share({ ...links, ...personal })).status).toBe(400);
    expect(await (await share(readLink)).json()).toMatchObject({
      visibility: "private",
    });
    expect(await (await share(read)).json()).toMatchObject({
      userIds: [],
      guildIds: [],
    });
  });
  test("a grant write that loses a race asks the owner to reload instead of claiming access changed", async () => {
    fixtureMeeting();
    const { revision } = await (await share(read)).json();
    const update = jest
      .spyOn(getMeetingHistoryRepository(), "updateAccessGrants")
      .mockResolvedValueOnce(false);
    const response = await share({
      kind: "grants",
      ...personal,
      revision,
      userIds: ["123456"],
      guildIds: [],
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "meeting_changed" });
    expect(update).toHaveBeenCalledTimes(1);
    expect(await (await share(read)).json()).toMatchObject({
      revision,
      userIds: [],
    });
  });
  test("a personal viewer cannot read recipients or change them", async () => {
    fixtureMeeting(personal, {
      ownerUserId: "other",
      accessGrants: [{ targetType: "user", userId: accountId }],
    });
    expect((await share(read)).status).toBe(403);
    const grants = {
      ...personal,
      kind: "grants",
      revision: "unknown",
      userIds: [],
      guildIds: [],
    };
    expect((await share(grants)).status).toBe(403);
    expect((await share({ ...grants, userIds: ["invalid"] })).status).toBe(400);
    expect(
      (await share({ ...grants, guildIds: Array(51).fill("12345") })).status,
    ).toBe(400);
  });
  test("requires acknowledgment, revokes old links on rotation and refuses stale edits", async () => {
    const rules = server();
    expect(await (await share(readLink)).json()).toEqual({
      kind: "server",
      policy: "public",
      visibility: "private",
      accessVersion: 0,
      shareId: null,
    });
    const publish = { ...links, visibility: "public" };
    expect((await share(publish)).status).toBe(400);
    const url = await (
      await share({ ...publish, acknowledgePublic: true })
    ).json();
    expect(url).toMatchObject({
      visibility: "public",
      shareId: expect.any(String),
    });
    const rotate = {
      ...guild,
      kind: "rotate",
      accessVersion: 0,
      expectedShareId: url.shareId,
    };
    const rotated = await (await share(rotate)).json();
    expect(rotated.shareId).not.toBe(url.shareId);
    expect(
      await getMeetingShareRepository().getByShareId(
        guild.serverId,
        url.shareId,
      ),
    ).toBeUndefined();
    expect((await share(rotate)).status).toBe(409);
    expect(
      (
        await share({
          ...links,
          expectedShareId: rotated.shareId,
          accessVersion: 2,
        })
      ).status,
    ).toBe(409);
    await expect(
      setMeetingShareVisibilityService({
        guildId: guild.serverId,
        meetingId: guild.id,
        visibility: "private",
        expectedShareId: url.shareId,
        sharedByUserId: accountId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    rules.mockResolvedValue({ meetingSharingPolicy: "off" });
    const edit = { ...links, expectedShareId: rotated.shareId };
    expect((await share(edit)).status).toBe(403);
    expect(
      await (await share({ ...edit, visibility: "private" })).json(),
    ).toMatchObject({ shareId: null, visibility: "private" });
    expect(
      await getMeetingShareRepository().getByShareId(
        guild.serverId,
        rotated.shareId,
      ),
    ).toBeUndefined();
  });
  test("rotating a public link respects a tightened server policy and cannot recreate a revoked link", async () => {
    const policy = server();
    const rotate = {
      kind: "rotate",
      ...guild,
      accessVersion: 0,
      expectedShareId: null,
    };
    expect((await share(rotate)).status).toBe(409);
    const current = await (
      await share({ ...links, visibility: "public", acknowledgePublic: true })
    ).json();
    expect(current.visibility).toBe("public");
    policy.mockResolvedValue({ meetingSharingPolicy: "server" });
    const replacement = await (
      await share({ ...rotate, expectedShareId: current.shareId })
    ).json();
    expect(replacement).toMatchObject({
      visibility: "server",
      shareId: expect.any(String),
    });
    expect(replacement.shareId).not.toBe(current.shareId);
    policy.mockResolvedValue({ meetingSharingPolicy: "off" });
    expect(
      (await share({ ...rotate, expectedShareId: replacement.shareId })).status,
    ).toBe(403);
    await share({
      ...links,
      visibility: "private",
      expectedShareId: replacement.shareId,
    });
    expect(
      (await share({ ...rotate, expectedShareId: replacement.shareId })).status,
    ).toBe(409);
    expect(await (await share(readLink)).json()).toMatchObject({
      visibility: "private",
      shareId: null,
    });
  });
  test("an unavailable channel permission check leaves automatic meeting sharing unchanged", async () => {
    server();
    guildFixture({ meetingCreatorId: "other", isAutoRecording: true });
    jest
      .spyOn(access, "ensureManageGuildWithBotFresh")
      .mockResolvedValue(false);
    const channel = jest
      .spyOn(permissions, "ensureUserCanManageChannel")
      .mockResolvedValue(null);
    const response = await share(links);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "rate_limited" });
    channel.mockResolvedValue(true);
    expect(await (await share(readLink)).json()).toMatchObject({
      visibility: "private",
      shareId: null,
    });
  });
  test("enforces server permission and policy independently, including after access changes", async () => {
    server("server");
    const manager = jest
      .spyOn(access, "ensureManageGuildWithBotFresh")
      .mockResolvedValue(false);
    const row = guildFixture({ meetingCreatorId: "other" });
    expect((await share(readLink)).status).toBe(403);
    manager.mockResolvedValue(true);
    expect(
      (await share({ ...links, visibility: "public", acknowledgePublic: true }))
        .status,
    ).toBe(403);
    expect(await (await share(links)).json()).toMatchObject({
      visibility: "server",
    });
    row.restrictedUserIds = [accountId];
    expect((await share(readLink)).status).toBe(404);
  });
});
