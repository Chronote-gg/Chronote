import { AppShell, Container } from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import SiteNavbar from "../components/SiteNavbar";
import {
  pagePaddingX,
  pagePaddingY,
  pagePaddingYCompact,
  shellHeights,
} from "../uiTokens";

import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { usePortalShellStyles } from "./portalShellStyles";
type PortalShellProps = {
  children: ReactNode;
  pathname: string;
  visualMode: boolean;
  useInnerScroll: boolean;
  showNavbar: boolean;
  layoutNavbar: boolean;
  navbarOpened: boolean;
  onNavbarToggle: () => void;
  onNavbarClose: () => void;
  headerContext: ComponentProps<typeof SiteHeader>["context"];
};
function useNavigationOverlay(
  desktop: boolean,
  opened: boolean,
  onClose: () => void,
) {
  const coversPage = !desktop && opened;
  useFocusReturn({ opened: coversPage });
  return {
    coversPage,
    hidden: !desktop && !opened,
    onKeyDown(event: KeyboardEvent) {
      // React also bubbles Escape from the account menu rendered outside the shell.
      if (
        coversPage &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        event.nativeEvent.composedPath().includes(event.currentTarget)
      ) {
        onClose();
      }
    },
  };
}

export default function PortalShell({
  children,
  pathname,
  visualMode,
  useInnerScroll,
  showNavbar,
  layoutNavbar,
  navbarOpened,
  onNavbarToggle,
  onNavbarClose,
  headerContext,
}: PortalShellProps) {
  const meetingsPage = pathname === "/portal/meetings";
  const { desktopNavbar, style, styles } = usePortalShellStyles(
    visualMode,
    layoutNavbar,
    useInnerScroll,
    meetingsPage,
  );
  const overlay = useNavigationOverlay(
    desktopNavbar,
    showNavbar && navbarOpened,
    onNavbarClose,
  );
  return (
    <AppShell
      onKeyDown={overlay.onKeyDown}
      padding={0}
      header={{ height: shellHeights.header }}
      footer={meetingsPage ? undefined : { height: shellHeights.footer }}
      style={style}
      navbar={
        showNavbar
          ? {
              width: "min(18.75rem, 40vw)",
              breakpoint: "sm",
              collapsed: { mobile: !navbarOpened },
            }
          : undefined
      }
      styles={styles}
    >
      <AppShell.Header p="md">
        <SiteHeader
          showNavbarToggle={showNavbar}
          navbarOpened={navbarOpened}
          onNavbarToggle={onNavbarToggle}
          context={headerContext}
        />
      </AppShell.Header>
      {showNavbar ? (
        <AppShell.Navbar p={0} id="portal-navigation" inert={overlay.hidden}>
          <SiteNavbar onClose={onNavbarClose} pathname={pathname} />
        </AppShell.Navbar>
      ) : null}
      <AppShell.Main
        inert={overlay.coversPage}
        data-testid={
          pathname === "/portal/meetings" ? "meeting-browse-scroll" : undefined
        }
      >
        <Container
          size="xl"
          w={meetingsPage ? "100%" : undefined}
          flex={meetingsPage ? "1 0 auto" : undefined}
          px={pagePaddingX}
          pt={pagePaddingY}
          pb={{
            base: useInnerScroll ? pagePaddingYCompact.base : pagePaddingY.base,
            md: useInnerScroll ? pagePaddingYCompact.md : pagePaddingY.md,
          }}
          style={{
            display: useInnerScroll ? "flex" : "block",
            flexDirection: useInnerScroll ? "column" : undefined,
            minHeight: 0,
            height: useInnerScroll ? "100%" : undefined,
          }}
        >
          {children}
        </Container>
        {meetingsPage ? <SiteFooter variant="compact" /> : null}
      </AppShell.Main>
      {meetingsPage ? null : (
        <AppShell.Footer inert={overlay.coversPage}>
          <SiteFooter variant="compact" />
        </AppShell.Footer>
      )}
    </AppShell>
  );
}
