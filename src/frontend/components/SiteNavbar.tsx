import { useOptionalMeetingBrowseContext } from "../contexts/MeetingBrowseContext";
import {
  Box,
  Divider,
  NavLink,
  ScrollArea,
  Stack,
  Text,
  ThemeIcon,
  useMantineTheme,
} from "@mantine/core";
import { usePrevious } from "@mantine/hooks";
import {
  IconCalendarEvent,
  IconHome,
  IconCreditCard,
  IconMessageCircle,
  IconPlug,
  IconSettings,
  IconUserCog,
  IconSparkles,
  IconUpload,
} from "@tabler/icons-react";
import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAuth } from "../contexts/AuthContext";
import { type Guild, useGuildContext } from "../contexts/GuildContext";
import MeetingSources, { type MeetingSource } from "./MeetingSources";
import type { MeetingBrowseScope } from "../../types/meetingBrowse";
import {
  meetingBrowseSearchSchema,
  selectMeetingSource,
} from "../utils/meetingBrowseSearch";
import { uiRadii } from "../uiTokens";
import classes from "./SiteNavbar.module.css";

type SiteNavbarProps = {
  onClose?: () => void;
  pathname: string;
};

type SiteNavbarViewProps = SiteNavbarProps & {
  authState: ReturnType<typeof useAuth>["state"];
  guilds: Guild[];
  selectedGuildId: string | null;
  onNavigate: (to: string) => void;
  scope?: MeetingBrowseScope;
  sources?: MeetingSource[];
  onSelect?: (scope: MeetingBrowseScope) => void;
};

type NavItem = {
  label: string;
  value:
    | "home"
    | "meetings"
    | "upload"
    | "personal-settings"
    | "ask"
    | "billing"
    | "settings";
  icon: ComponentType<{ size?: number }>;
  requiresAuth: boolean;
  requiresManage?: boolean;
  to?: string;
};

const PERSONAL_NAV_ITEMS: NavItem[] = [
  {
    label: "Home",
    value: "home",
    icon: IconHome,
    requiresAuth: true,
    to: "/portal",
  },
  {
    label: "Ask",
    value: "ask",
    icon: IconSparkles,
    requiresAuth: true,
    to: "/portal/ask",
  },
  {
    label: "Meetings",
    value: "meetings",
    icon: IconCalendarEvent,
    requiresAuth: true,
    to: "/portal/meetings",
  },
  {
    label: "Upload Media",
    value: "upload",
    icon: IconUpload,
    requiresAuth: true,
    to: "/portal/upload",
  },
  {
    label: "Personal Settings",
    value: "personal-settings",
    icon: IconUserCog,
    requiresAuth: true,
    to: "/portal/settings",
  },
];

const SERVER_NAV_ITEMS: NavItem[] = [
  {
    label: "Billing",
    value: "billing",
    icon: IconCreditCard,
    requiresAuth: true,
    requiresManage: true,
  },
  {
    label: "Server Settings",
    value: "settings",
    icon: IconSettings,
    requiresAuth: true,
    requiresManage: true,
  },
];

const MCP_SETUP_URL = "https://docs.chronote.gg/integrations/remote-mcp";
const SUPPORT_EMAIL = "basic@basicbit.net";
const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
  "Chronote support",
)}`;

const NavSection = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <Stack gap={6}>
    <Text size="xs" fw={700} c="dimmed" truncate="end">
      {label}
    </Text>
    {children}
  </Stack>
);

function resolveNavigationScope({
  pathname,
  scope,
  selectedGuildId,
}: Pick<SiteNavbarViewProps, "pathname" | "scope" | "selectedGuildId">) {
  const serverIdFromPath = pathname.match(/\/portal\/server\/([^/]+)/)?.[1];
  const activeScope: MeetingBrowseScope =
    scope ??
    (serverIdFromPath
      ? { kind: "guild", serverId: serverIdFromPath }
      : { kind: "all" });
  const accountPage = /^\/portal(?:\/ask)?\/?$/.test(pathname);
  const activeServerId =
    activeScope.kind === "guild"
      ? activeScope.serverId
      : accountPage
        ? selectedGuildId
        : null;
  return { activeScope, accountPage, activeServerId };
}

export function SiteNavbarView({
  authState,
  guilds,
  onClose,
  onNavigate,
  pathname,
  selectedGuildId,
  scope,
  sources = guilds.filter((guild) => guild.canBrowse !== false),
  onSelect,
}: SiteNavbarViewProps) {
  const theme = useMantineTheme();
  const viewportRef = useRef<HTMLDivElement>(null);
  const activeLinkRef = useRef<HTMLAnchorElement>(null);
  const onMeetings = pathname === "/portal/meetings";
  const wasOnMeetings = usePrevious(onMeetings);
  useEffect(() => {
    // Leaving Meetings restores the footer and can clip the selected link.
    if (!wasOnMeetings || onMeetings) return;
    const viewport = viewportRef.current?.getBoundingClientRect();
    const link = activeLinkRef.current;
    if (!viewport || !link) return;
    const { top, bottom } = link.getBoundingClientRect();
    if (top < viewport.top || bottom > viewport.bottom) {
      link.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }, [wasOnMeetings, onMeetings]);

  const { activeScope, accountPage, activeServerId } = resolveNavigationScope({
    pathname,
    scope,
    selectedGuildId,
  });
  const resolvedGuild = guilds.find((guild) => guild.id === activeServerId);
  const canManage = resolvedGuild?.canManage ?? false;
  const canBrowse = resolvedGuild && resolvedGuild.canBrowse !== false;
  const isAuthenticated = authState === "authenticated";
  const navRadius = theme.radius[uiRadii.control];

  const resolveServerPath = (page: string) =>
    activeServerId
      ? `/portal/server/${activeServerId}/${page}`
      : "/portal/select-server";
  const isServerNavActive = (page: string) =>
    new RegExp(`^/portal/server/[^/]+/${page}(?:/|$)`).test(pathname);
  const resolveItemDescription = (item: NavItem) => {
    if (item.to) return undefined;
    if (!activeServerId) return undefined;
    if (item.requiresManage && !canManage) return "Requires Manage Server";
    if (!canBrowse && item.value !== "settings") return "Settings access only";
    return undefined;
  };
  const resolveDestination = (item: NavItem) => {
    if (
      (item.requiresAuth && !isAuthenticated) ||
      (!item.to && !canBrowse && item.value !== "settings") ||
      (item.requiresManage && !canManage)
    )
      return undefined;
    return item.to ?? resolveServerPath(item.value);
  };
  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon;
    const isActive =
      (item.value === "ask" && isServerNavActive("ask")) ||
      (item.to
        ? pathname.replace(/\/$/, "") === item.to
        : isServerNavActive(item.value));
    const destination = resolveDestination(item);
    const disabled = destination === undefined;
    return (
      <NavLink
        key={item.value}
        href={destination}
        aria-disabled={disabled || undefined}
        aria-current={isActive ? "page" : undefined}
        ref={isActive ? activeLinkRef : undefined}
        label={item.label}
        description={resolveItemDescription(item)}
        data-testid={`nav-${item.value}`}
        leftSection={
          <ThemeIcon
            variant={isActive ? "light" : "transparent"}
            color={isActive ? "brand" : "gray"}
            size={28}
          >
            <Icon size={18} />
          </ThemeIcon>
        }
        active={isActive}
        disabled={disabled}
        onClick={
          disabled
            ? undefined
            : (event) => {
                if (
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                )
                  return;
                event.preventDefault();
                onNavigate(destination);
                onClose?.();
              }
        }
        style={{
          borderRadius: navRadius,
        }}
      />
    );
  };

  return (
    <ScrollArea
      className={classes.navigation}
      h="100%"
      viewportRef={viewportRef}
      offsetScrollbars
      data-visual-scroll
    >
      <Stack gap="sm" p="md">
        <NavSection label="Workspace">
          <Stack gap={4}>
            {PERSONAL_NAV_ITEMS.map(renderNavItem)}
            {isAuthenticated ? (
              <NavLink
                href={MCP_SETUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                label="Connect an AI assistant"
                description="Use Chronote meeting notes in your AI assistant with MCP."
                leftSection={
                  <ThemeIcon variant="transparent" color="gray" size={34}>
                    <IconPlug size={18} />
                  </ThemeIcon>
                }
                onClick={onClose}
                style={{ borderRadius: navRadius }}
              />
            ) : null}
          </Stack>
        </NavSection>

        <Divider />

        <Box visibleFrom={pathname === "/portal/meetings" ? "sm" : undefined}>
          <NavSection
            label={pathname.endsWith("/ask") ? "Meeting library" : "Sources"}
          >
            <MeetingSources
              sources={sources}
              scope={activeScope}
              onSelect={(next) => {
                onSelect?.(next);
                onClose?.();
              }}
            />
          </NavSection>
        </Box>
        {(!accountPage || activeServerId) && (
          <NavSection
            label={resolvedGuild && accountPage ? resolvedGuild.name : "Server"}
          >
            {!activeServerId && (
              <Text size="xs" c="dimmed">
                Choose a server first
              </Text>
            )}
            <Stack gap={4}>{SERVER_NAV_ITEMS.map(renderNavItem)}</Stack>
          </NavSection>
        )}

        <Divider />

        <NavSection label="Help">
          <NavLink
            component="button"
            label="Support"
            description="Email support"
            data-testid="nav-support"
            leftSection={
              <ThemeIcon variant="transparent" color="gray" size={34}>
                <IconMessageCircle size={18} />
              </ThemeIcon>
            }
            onClick={() => window.open(SUPPORT_MAILTO, "_blank")}
            style={{ borderRadius: theme.radius[uiRadii.control] }}
          />
        </NavSection>
      </Stack>
    </ScrollArea>
  );
}

export function SiteNavbar({ onClose, pathname }: SiteNavbarProps) {
  const { state: authState } = useAuth();
  const { selectedGuildId, setSelectedGuildId, guilds } = useGuildContext();
  const browse = useOptionalMeetingBrowseContext();
  const rawSearch = useSearch({ strict: false });
  const search = meetingBrowseSearchSchema.parse(rawSearch);
  const scope: MeetingBrowseScope =
    pathname === "/portal/meetings"
      ? search.scope === "guild" && search.serverId
        ? { kind: "guild", serverId: search.serverId }
        : search.scope === "personal"
          ? { kind: "personal" }
          : { kind: "all" }
      : pathname.match(/\/portal\/server\/([^/]+)/)?.[1]
        ? { kind: "guild", serverId: pathname.split("/")[3] }
        : { kind: "all" };
  const navigate = useNavigate();

  return (
    <SiteNavbarView
      authState={authState}
      guilds={guilds}
      onClose={onClose}
      onNavigate={(to) => navigate({ to })}
      pathname={pathname}
      selectedGuildId={selectedGuildId}
      scope={scope}
      sources={browse?.sources}
      onSelect={(next) => {
        setSelectedGuildId(
          next.kind === "guild" &&
            guilds.some((guild) => guild.id === next.serverId)
            ? next.serverId
            : null,
        );
        navigate({
          to: "/portal/meetings",
          search: selectMeetingSource(search, next),
        });
      }}
    />
  );
}

export default SiteNavbar;
