import {
  ActionIcon,
  Box,
  Button,
  Container,
  Group,
  Menu,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
  useMantineTheme,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconMenu2,
  IconUser,
  IconMoonStars,
  IconSun,
  IconBrandGithub,
  IconSwitchHorizontal,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { uiControls } from "../uiTokens";
import SiteHeaderLogo from "./SiteHeaderLogo";
import { useAuth } from "../contexts/AuthContext";
import { resetAnalyticsIdentity } from "../services/analytics";

type SiteHeaderProps = {
  showNavbarToggle?: boolean;
  navbarOpened: boolean;
  onNavbarToggle: () => void;
  context?: "marketing" | "portal-personal" | "portal-server" | "portal-select";
};

type AuthState = ReturnType<typeof useAuth>["state"];
type AuthUser = ReturnType<typeof useAuth>["user"];

type AdminCtaProps = {
  isSuperAdmin: boolean;
  isMobile: boolean;
};

function AdminCta({ isSuperAdmin, isMobile }: AdminCtaProps) {
  if (!isSuperAdmin) return null;
  return (
    <Button
      component={Link}
      to="/admin"
      variant="outline"
      color="gray"
      size={isMobile ? "xs" : "sm"}
      data-testid="admin-cta"
    >
      Admin
    </Button>
  );
}

type PortalCtaProps = {
  showPortalCta: boolean;
  authState: AuthState;
  portalLabel: string;
  portalPath: string;
  loginUrl: string;
  loading: boolean;
  isMobile: boolean;
};

function PortalCtaButton({
  showPortalCta,
  authState,
  portalLabel,
  portalPath,
  loginUrl,
  loading,
  isMobile,
}: PortalCtaProps) {
  if (!showPortalCta) return null;
  const sharedProps = {
    variant: "light" as const,
    color: "brand" as const,
    size: isMobile ? "xs" : "sm",
    "data-testid": "portal-cta",
  };
  if (authState === "authenticated") {
    return (
      <Button component={Link} to={portalPath} {...sharedProps}>
        {portalLabel}
      </Button>
    );
  }
  return (
    <Button component="a" href={loginUrl} disabled={loading} {...sharedProps}>
      {portalLabel}
    </Button>
  );
}

type LogoutButtonProps = {
  authState: AuthState;
  user: AuthUser;
  logoutUrl: string;
};

function LogoutButton({ authState, user, logoutUrl }: LogoutButtonProps) {
  if (authState !== "authenticated") return null;
  const displayName = user?.username?.trim();
  const tooltipLabel = displayName
    ? `Signed in as ${displayName}`
    : "Switch account";
  return (
    <Tooltip label={tooltipLabel}>
      <ActionIcon
        component="a"
        href={logoutUrl}
        // Sign-out is a full page navigation to the server route, so the React
        // tree is torn down and never re-renders as unauthenticated. Clearing
        // the identity here is what actually unlinks the browser from the
        // account, which the privacy policy says signing out does. Matters most
        // on a shared browser, where the next person would otherwise be
        // attributed to the previous account.
        onClick={() => resetAnalyticsIdentity()}
        variant="outline"
        size="sm"
        aria-label="Switch account"
        data-testid="logout-cta"
      >
        <IconSwitchHorizontal style={uiControls.icon} />
      </ActionIcon>
    </Tooltip>
  );
}

type GithubLinkProps = {
  showGithubLink: boolean;
};

function GithubLink({ showGithubLink }: GithubLinkProps) {
  if (!showGithubLink) return null;
  return (
    <Tooltip label="GitHub">
      <ActionIcon
        component="a"
        href="https://github.com/Chronote-gg/chronote"
        target="_blank"
        rel="noreferrer"
        variant="outline"
        size="sm"
        aria-label="GitHub repository"
      >
        <IconBrandGithub style={uiControls.icon} />
      </ActionIcon>
    </Tooltip>
  );
}

type ThemeToggleProps = {
  isDark: boolean;
  onToggle: () => void;
};

function ThemeToggle({ isDark, onToggle }: ThemeToggleProps) {
  return (
    <Tooltip label={isDark ? "Switch to light mode" : "Switch to dark mode"}>
      <ActionIcon
        variant="outline"
        size="sm"
        onClick={onToggle}
        aria-label="Toggle color scheme"
        data-testid="theme-toggle"
      >
        {isDark ? (
          <IconSun style={uiControls.icon} />
        ) : (
          <IconMoonStars style={uiControls.icon} />
        )}
      </ActionIcon>
    </Tooltip>
  );
}

const mobileActionStyle = {
  minWidth: uiControls.touch,
  minHeight: uiControls.touch,
};

type HeaderActionsProps = {
  portalLayout: boolean;
  isSuperAdmin: boolean;
  showPortalCta: boolean;
  authState: AuthState;
  portalLabel: string;
  portalPath: string;
  loginUrl: string;
  loading: boolean;
  user: AuthUser;
  logoutUrl: string;
  showGithubLink: boolean;
  isMobile: boolean;
  isDark: boolean;
  onToggleTheme: () => void;
};

function HeaderActions({
  portalLayout,
  isSuperAdmin,
  showPortalCta,
  authState,
  portalLabel,
  portalPath,
  loginUrl,
  loading,
  user,
  logoutUrl,
  showGithubLink,
  isMobile,
  isDark,
  onToggleTheme,
}: HeaderActionsProps) {
  if (isMobile) {
    return (
      <Menu
        position="bottom-end"
        withinPortal
        styles={
          portalLayout
            ? {
                item: { minHeight: uiControls.touch },
                dropdown: { maxWidth: "calc(100vw - 16px)" },
              }
            : undefined
        }
      >
        <Menu.Target>
          <ActionIcon
            variant="outline"
            size="lg"
            aria-label="Open account menu"
            data-testid="header-menu"
            style={mobileActionStyle}
          >
            {portalLayout ? (
              <IconUser style={uiControls.iconLarge} />
            ) : (
              <IconMenu2 style={uiControls.icon} />
            )}
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {showPortalCta &&
            (authState === "authenticated" ? (
              <Menu.Item
                component={Link}
                to={portalPath}
                data-testid="portal-cta"
              >
                {portalLabel}
              </Menu.Item>
            ) : (
              <Menu.Item
                component="a"
                href={loginUrl}
                disabled={loading}
                data-testid="portal-cta"
              >
                {portalLabel}
              </Menu.Item>
            ))}
          {isSuperAdmin && (
            <Menu.Item component={Link} to="/admin" data-testid="admin-cta">
              Admin
            </Menu.Item>
          )}
          {authState === "authenticated" && (
            <Menu.Item
              component="a"
              href={logoutUrl}
              onClick={() => resetAnalyticsIdentity()}
              data-testid="logout-cta"
            >
              Switch account
            </Menu.Item>
          )}
          {showGithubLink && (
            <Menu.Item
              component="a"
              href="https://github.com/Chronote-gg/chronote"
              target="_blank"
              rel="noreferrer"
            >
              GitHub repository
            </Menu.Item>
          )}
          <Menu.Item onClick={onToggleTheme} data-testid="theme-toggle">
            {isDark ? "Switch to light mode" : "Switch to dark mode"}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    );
  }
  return (
    <Group gap="sm" align="center" wrap="nowrap">
      <AdminCta isSuperAdmin={isSuperAdmin} isMobile={isMobile} />
      <PortalCtaButton
        showPortalCta={showPortalCta}
        authState={authState}
        portalLabel={portalLabel}
        portalPath={portalPath}
        loginUrl={loginUrl}
        loading={loading}
        isMobile={isMobile}
      />
      <LogoutButton authState={authState} user={user} logoutUrl={logoutUrl} />
      <GithubLink showGithubLink={showGithubLink} />
      <ThemeToggle isDark={isDark} onToggle={onToggleTheme} />
    </Group>
  );
}

type PortalHeaderShellProps = {
  isMobile: boolean;
  showNavbarToggle: boolean;
  navbarOpened: boolean;
  onNavbarToggle: () => void;
  logo: ReactNode;
  rightControls: ReactNode;
  headerPaddingRight: string;
};

function PortalHeaderShell({
  isMobile,
  showNavbarToggle,
  navbarOpened,
  onNavbarToggle,
  logo,
  rightControls,
  headerPaddingRight,
}: PortalHeaderShellProps) {
  return (
    <Box
      h="100%"
      style={{
        display: "grid",
        gridTemplateColumns: isMobile
          ? "auto minmax(0, 1fr) auto"
          : "minmax(0, 1fr) minmax(40px, 12rem) minmax(max-content, 1fr)",
        alignItems: "center",
      }}
    >
      <Box>
        {showNavbarToggle ? (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="lg"
            style={mobileActionStyle}
            aria-controls="portal-navigation"
            aria-expanded={navbarOpened}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onNavbarToggle();
            }}
            hiddenFrom="sm"
            aria-label={navbarOpened ? "Close navigation" : "Open navigation"}
          >
            <IconMenu2 style={uiControls.icon} />
          </ActionIcon>
        ) : null}
      </Box>
      <Box
        style={{
          container: "portal-logo / inline-size",
          display: "grid",
          justifyItems: "center",
        }}
      >
        {logo}
      </Box>
      <Box style={{ justifySelf: "end", paddingRight: headerPaddingRight }}>
        {rightControls}
      </Box>
    </Box>
  );
}

export function SiteHeader({
  showNavbarToggle = true,
  navbarOpened,
  onNavbarToggle,
  context = "marketing",
}: SiteHeaderProps) {
  const theme = useMantineTheme();
  const isMobile = useMediaQuery(`(max-width: ${theme.breakpoints.sm})`);
  const { toggleColorScheme } = useMantineColorScheme({
    keepTransitions: true,
  });
  const computedScheme = useComputedColorScheme("dark");
  const isDark = computedScheme === "dark";
  const { state: authState, loginUrl, logoutUrl, loading, user } = useAuth();
  const switchAccountUrl = new URL(logoutUrl, window.location.href);
  switchAccountUrl.searchParams.set("interaction", "consent");

  const showPortalCta = context !== "portal-select";
  const showGithubLink = true;
  const isPortalLayout = context !== "marketing";
  const portalLabel =
    authState === "authenticated" && context === "portal-server"
      ? "Switch server"
      : authState === "authenticated" && context === "portal-personal"
        ? "Servers"
        : "Open portal";
  const portalPath =
    context === "portal-server" || context === "portal-personal"
      ? "/portal/select-server"
      : "/portal";
  const isSuperAdmin =
    authState === "authenticated" && Boolean(user?.isSuperAdmin);
  const headerPaddingRight = isMobile ? "0px" : theme.spacing.sm;

  const logo = <SiteHeaderLogo isMobile={isMobile} />;
  const rightControls = (
    <HeaderActions
      portalLayout={isPortalLayout}
      isSuperAdmin={isSuperAdmin}
      showPortalCta={showPortalCta}
      authState={authState}
      portalLabel={portalLabel}
      portalPath={portalPath}
      loginUrl={loginUrl}
      loading={loading}
      user={user}
      logoutUrl={switchAccountUrl.toString()}
      showGithubLink={showGithubLink}
      isMobile={isMobile}
      isDark={isDark}
      onToggleTheme={toggleColorScheme}
    />
  );

  if (isPortalLayout) {
    return (
      <PortalHeaderShell
        isMobile={isMobile}
        showNavbarToggle={showNavbarToggle}
        navbarOpened={navbarOpened}
        onNavbarToggle={onNavbarToggle}
        logo={logo}
        rightControls={rightControls}
        headerPaddingRight={headerPaddingRight}
      />
    );
  }

  return (
    <Container size="xl" h="100%">
      <Group h="100%" justify="space-between" wrap="nowrap">
        <Box
          style={{
            container: "portal-logo / inline-size",
            flex: 1,
            minWidth: 0,
            display: "flex",
          }}
        >
          {logo}
        </Box>
        {rightControls}
      </Group>
    </Container>
  );
}

export default SiteHeader;
