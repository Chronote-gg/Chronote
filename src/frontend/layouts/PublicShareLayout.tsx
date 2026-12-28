import { LoadingOverlay, Stack } from "@mantine/core";
import type { ReactNode } from "react";
import Surface from "../components/Surface";
import { useSharePageMeta } from "../hooks/useSharePageMeta";
import { uiOverlays } from "../uiTokens";
import { MarketingShell } from "./MarketingLayout";

export function PublicShareLayout({
  children,
  header,
  isLoading,
}: {
  children: ReactNode;
  header?: ReactNode;
  isLoading: boolean;
}) {
  useSharePageMeta();
  return (
    <MarketingShell size="md">
      <Stack gap="lg">
        {header}
        <Surface p="lg" style={{ position: "relative", overflow: "hidden" }}>
          <LoadingOverlay
            visible={isLoading}
            overlayProps={uiOverlays.loading}
            loaderProps={{ size: "md" }}
          />
          {children}
        </Surface>
      </Stack>
    </MarketingShell>
  );
}
