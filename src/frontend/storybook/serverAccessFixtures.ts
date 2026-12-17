import type { ServerAccessPolicy } from "../../services/serverAccessPolicy";

export const serverAccessFixtures = {
  "serverAccess.get": {
    revision: 0,
    portal: { mode: "all" },
    channelAccess: { mode: "off" },
    attendees: true,
  } satisfies ServerAccessPolicy,
  "serverAccess.roles": [{ id: "reviewers", name: "Reviewers" }],
  "serverAccess.channels": [],
  "serverAccess.channel": { revision: 0, roleIds: [] },
};
