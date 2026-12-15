import type { ReactNode } from "react";
import { Box, ScrollArea, Stack, useMantineTheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { uiSpacing } from "../../../uiTokens";
import Surface from "../../../components/Surface";

type MeetingFullScreenLayoutProps = {
  left: ReactNode;
  right: ReactNode;
};

export function MeetingTranscriptSurface({
  children,
  contained,
}: {
  children: ReactNode;
  contained: boolean;
}) {
  return (
    <Surface
      p="md"
      style={
        contained
          ? {
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }
          : undefined
      }
    >
      {children}
    </Surface>
  );
}

export function MeetingFullScreenNotes({ children }: { children: ReactNode }) {
  return (
    <ScrollArea
      style={{ flex: 1, minHeight: 0 }}
      offsetScrollbars
      type="always"
      scrollbarSize={10}
      data-visual-scroll
      data-testid="meeting-detail-left-scroll"
      styles={{
        viewport: {
          paddingRight: `var(--mantine-spacing-${uiSpacing.scrollAreaGutter})`,
        },
      }}
    >
      <Stack gap="md">{children}</Stack>
    </ScrollArea>
  );
}

export function MeetingFullScreenLayout({
  left,
  right,
}: MeetingFullScreenLayoutProps) {
  const theme = useMantineTheme();
  // Mantine breakpoints are CSS length strings (typically `em`).
  const isLgUp = useMediaQuery(`(min-width: ${theme.breakpoints.lg})`);

  return (
    <Box
      style={{
        flex: 1,
        minHeight: 0,
        display: "grid",
        gap: theme.spacing.lg,
        gridTemplateColumns: isLgUp ? "5fr 7fr" : "1fr",
        gridTemplateRows: isLgUp
          ? "minmax(0, 1fr)"
          : "minmax(0, 0.9fr) minmax(0, 1.1fr)",
      }}
    >
      <Box
        style={{
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
        }}
      >
        {left}
      </Box>
      <Box
        style={{
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
        }}
      >
        {right}
      </Box>
    </Box>
  );
}

export default MeetingFullScreenLayout;
