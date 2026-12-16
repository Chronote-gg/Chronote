import { getMockStore } from "../../src/repositories/mockStore";

export function firstMockMeeting() {
  const store = getMockStore();
  const guildId = store.userGuilds[0].id;
  const [meeting] = store.meetingHistoryByGuild.get(guildId) ?? [];
  expect(meeting).toBeDefined();
  return { guildId, meeting, userId: store.user.id };
}
