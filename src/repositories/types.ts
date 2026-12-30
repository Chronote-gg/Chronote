export type DiscordGuild = {
  id: string;
  name: string;
  icon?: string | null;
  permissions?: string;
  owner?: boolean;
  owner_id?: string;
  // Get Guild includes roles. Partial guilds from the account lists omit them.
  roles?: DiscordRole[];
};

export type DiscordPermissionOverwrite = {
  id: string;
  type: number;
  allow: string;
  deny: string;
};

export type DiscordRole = {
  id: string;
  name?: string;
  permissions: string;
};

export type DiscordGuildMember = {
  joined_at?: string;
  nick?: string | null;
  avatar?: string | null;
  user?: {
    id: string;
    bot?: boolean;
    username?: string;
    global_name?: string | null;
    avatar?: string | null;
  };
  roles: string[];
  permissions?: string;
};

export type DiscordChannel = {
  id: string;
  name: string;
  type: number;
  position?: number;
  permission_overwrites?: DiscordPermissionOverwrite[];
};
