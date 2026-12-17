import type { ConfigEntry } from "./types";
import { CONFIG_KEYS } from "./keys";
import { scope } from "./configEntryBuilders";

export const attendeeAccessConfigEntry: ConfigEntry = {
  key: CONFIG_KEYS.meetings.attendeeAccessEnabled,
  label: "Attendee access",
  description:
    "Include recorded participants, including meeting chat participants, when they have access to the server portal.",
  category: "Library",
  group: "Standard",
  valueType: "boolean",
  defaultValue: true,
  scopes: {
    server: scope(true, true, "admin", "toggle"),
  },
  ui: { type: "toggle" },
};
