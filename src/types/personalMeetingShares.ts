import { z } from "zod";
const ids = z.array(z.string().regex(/^\d{5,25}$/)).max(50);
export const personalTargets = { userIds: ids, guildIds: ids };
