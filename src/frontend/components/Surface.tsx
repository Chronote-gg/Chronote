import { Paper, PaperProps, useComputedColorScheme } from "@mantine/core";
import type { ComponentPropsWithoutRef } from "react";
import { uiGradients, uiRadii, uiSurfaces } from "../uiTokens";

type SurfaceProps = PaperProps &
  ComponentPropsWithoutRef<"div"> & {
    tone?: "default" | "raised" | "soft";
  };

export function Surface({ tone = "default", style, ...props }: SurfaceProps) {
  const scheme = useComputedColorScheme("dark");
  const isDark = scheme === "dark";

  const backgroundColor =
    tone === "soft"
      ? uiSurfaces.softBackground(isDark)
      : "var(--chronote-panel, var(--mantine-color-default))";

  const shadow =
    tone === "raised" ? uiSurfaces.raisedShadow(isDark) : undefined;

  return (
    <Paper
      withBorder
      radius={uiRadii.surface}
      shadow={tone === "raised" ? undefined : "sm"}
      style={{
        backgroundColor,
        backgroundImage:
          tone === "soft" ? uiGradients.surfaceSoft(isDark) : undefined,
        borderColor:
          "var(--chronote-border, var(--mantine-color-default-border))",
        boxShadow: shadow,
        ...style,
      }}
      {...props}
    />
  );
}

export default Surface;
