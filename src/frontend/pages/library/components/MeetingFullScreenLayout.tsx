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
      p="sm"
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
      <Stack gap="xs">{children}</Stack>
    </ScrollArea>
  );
}

export function MeetingFullScreenLayout({
  left,
  right,
}: MeetingFullScreenLayoutProps) {
  const theme = useMantineTheme();
  const sideBySide = useMediaQuery("(min-width: 57em)");

  return (
    <Box
      style={{
        flex: 1,
        minHeight: 0,
        display: "grid",
        gap: theme.spacing.sm,
        gridTemplateColumns: sideBySide
          ? "minmax(0, 7fr) minmax(0, 5fr)"
          : "minmax(0, 1fr)",
        gridTemplateRows: sideBySide
          ? "minmax(0, 1fr)"
          : "minmax(0, 3fr) minmax(0, 2fr)",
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
