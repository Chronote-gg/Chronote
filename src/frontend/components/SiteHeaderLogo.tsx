import { Box, Group } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { uiLinks } from "../uiTokens";
import Wordmark from "./Wordmark";
import classes from "./SiteHeaderLogo.module.css";

type SiteHeaderLogoProps = {
  isMobile: boolean;
};

export function SiteHeaderLogo({ isMobile }: SiteHeaderLogoProps) {
  return (
    <Link to="/" style={uiLinks.plain} data-testid="site-logo">
      <Group
        gap="sm"
        align="center"
        justify={isMobile ? "center" : undefined}
        wrap="nowrap"
        className={classes.logo}
      >
        <Box
          component="img"
          src="/meeting_notes_original_logo.png"
          alt="Chronote logo"
          style={{ width: 40, height: 40 }}
        />
        <Wordmark size={isMobile ? "lg" : "xl"} />
      </Group>
    </Link>
  );
}

export default SiteHeaderLogo;
