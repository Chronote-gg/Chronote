import { readServerAccessPolicy } from "./serverAccessPolicy";

export async function readAttendeeAccessSetting<Fallback extends false | null>(
  guildId: string,
  whenUnreadable: Fallback,
): Promise<boolean | Fallback> {
  const policy = await readServerAccessPolicy(guildId);
  return policy?.attendees ?? whenUnreadable;
}

export const resolveAttendeeAccessEnabled = (guildId: string) =>
  readAttendeeAccessSetting(guildId, false);
