import { AppShell, Container } from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import "../features/home/brand.css";
import classes from "./PortalShell.module.css";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import SiteNavbar from "../components/SiteNavbar";
import {
  pagePaddingX,
  pagePaddingY,
  pagePaddingYCompact,
  shellHeights,
} from "../uiTokens";

import { usePortalShellStyles } from "./portalShellStyles";
type PortalShellProps = {
  children: ReactNode;
  pathname: string;
  flowFooter: boolean;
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
  const shellRef = useRef<HTMLDivElement>(null);
  useFocusReturn({ opened: coversPage });
  useEffect(() => {
    const shell = shellRef.current;
    if (!coversPage || !shell) return;
    // A blank tap can focus the body. Check for menus before document handlers
    // dismiss them, even when WebKit has left focus on the body.
    const body = shell.ownerDocument.body;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target !== body && !event.composedPath().includes(shell))
        return;
      if (shell.querySelector('[aria-haspopup="menu"][aria-expanded="true"]'))
        return;
      onClose();
    };
    body.addEventListener("keydown", onEscape);
    return () => body.removeEventListener("keydown", onEscape);
  }, [coversPage, onClose]);
  return { shellRef, coversPage, hidden: !desktop && !opened };
}

export default function PortalShell({
  children,
  pathname,
  flowFooter,
  visualMode,
  useInnerScroll,
  showNavbar,
  layoutNavbar,
  navbarOpened,
  onNavbarToggle,
  onNavbarClose,
  headerContext,
}: PortalShellProps) {
  const { desktopNavbar, style, styles } = usePortalShellStyles(
    visualMode,
    layoutNavbar,
    useInnerScroll,
    flowFooter,
  );
  const overlay = useNavigationOverlay(
    desktopNavbar,
    showNavbar && navbarOpened,
    onNavbarClose,
  );
  return (
    <AppShell
      ref={overlay.shellRef}
      data-brand="chronote"
      className={classes.workspace}
      padding={0}
      header={{ height: shellHeights.header }}
      footer={flowFooter ? undefined : { height: shellHeights.footer }}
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
          w={flowFooter ? "100%" : undefined}
          flex={flowFooter ? "1 0 auto" : undefined}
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
        {flowFooter ? <SiteFooter variant="compact" /> : null}
      </AppShell.Main>
      {flowFooter ? null : (
        <AppShell.Footer inert={overlay.coversPage}>
          <SiteFooter variant="compact" />
        </AppShell.Footer>
      )}
    </AppShell>
  );
}
