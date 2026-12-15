export type MeetingBrowseScope =
  { kind: "all" } | { kind: "personal" } | { kind: "guild"; serverId: string };
export type MeetingBrowseFilters = {
  scope: MeetingBrowseScope;
  attendedOnly: boolean;
  channelId?: string;
};
