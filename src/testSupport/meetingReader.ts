import type { GuildPrincipal } from "../services/guildHistoryAuthorityService";
import type { ServerAccessPolicy } from "../services/serverAccessPolicy";

export function currentMember(
  authority: GuildPrincipal["authority"] = null,
): GuildPrincipal {
  return {
    authority,
    roles: [],
    roleIds: [],
    canManage: !!authority,
    bot: false,
  };
}
export const channelPolicy: ServerAccessPolicy = {
  revision: 1,
  attendees: true,
  portal: { mode: "all" },
  channelAccess: { mode: "all" },
};
