import type { MantineTheme } from "@mantine/core";

export const uiRadii = {
  base: "md",
  surface: "md",
  control: "md",
  badge: "sm",
  bubble: "md",
  icon: "md",
} as const;

export const pagePaddingX = { base: "md", md: "lg" } as const;
export const pagePaddingY = { base: "lg", md: "xl" } as const;
export const pagePaddingYCompact = { base: "xs", md: "sm" } as const;
export const shellHeights = { header: 72, footer: 56 } as const;
export const uiSpacing = {
  scrollAreaGutter: "sm",
} as const;

export const uiColors = {
  accentBorder: "var(--mantine-color-cyan-5)",
  highlightBorder: "var(--mantine-color-brand-6)",
  highlightBorderSoft: "var(--mantine-color-brand-4)",
  linkAccent: "var(--mantine-color-brand-4)",
} as const;

export const uiBorders = {
  defaultWidth: 1,
  accentWidth: 2,
  highlightWidth: 2,
} as const;

const uppercaseKicker = (letterSpacing: string, fontWeight: number) => ({
  textTransform: "uppercase" as const,
  letterSpacing,
  fontWeight,
});

export const uiTypography = {
  heroKicker: uppercaseKicker("0.14em", 700),
  sectionEyebrow: uppercaseKicker("0.12em", 600),
  stepKicker: uppercaseKicker("0.12em", 700),
  metricLabel: {
    textTransform: "uppercase" as const,
    fontWeight: 600,
  },
  logo: {
    fontFamily:
      '"Zen Dots", Inter, system-ui, -apple-system, Segoe UI, sans-serif',
    display: "inline-block",
    letterSpacing: "-0.02em",
    lineHeight: 1,
    transform: "scaleY(1.1)",
    transformOrigin: "center",
    fontWeight: 850,
  },
} as const;

export const uiLinks = {
  plain: { textDecoration: "none" },
} as const;

export const uiEffects = {
  accentInset: `inset 4px 0 0 ${uiColors.accentBorder}`,
  activeInset: `inset 3px 0 0 ${uiColors.highlightBorder}`,
} as const;

export const uiOverlays = {
  loading: {
    blur: 2,
    backgroundOpacity: 0.3,
    radius: uiRadii.surface,
  },
  modal: {
    blur: 2,
    backgroundOpacity: 0.3,
  },
} as const;

export const uiSurfaces = {
  softBackground: (isDark: boolean) =>
    isDark ? "rgba(22, 26, 36, 0.66)" : "rgba(248, 250, 255, 0.95)",
  raisedShadow: (isDark: boolean) =>
    isDark
      ? "0 18px 40px rgba(0, 0, 0, 0.45)"
      : "0 18px 40px rgba(15, 23, 42, 0.12)",
} as const;

export const shellBorder = (theme: MantineTheme, isDark: boolean) =>
  `1px solid ${isDark ? theme.colors.dark[4] : theme.colors.gray[2]}`;

export const shellHeaderBackground = (isDark: boolean) =>
  isDark ? "rgba(12, 15, 24, 0.92)" : "rgba(246, 248, 252, 0.92)";

export const shellFooterBackground = (isDark: boolean) =>
  isDark ? "rgba(12, 15, 24, 0.78)" : "rgba(246, 248, 252, 0.9)";

export const shellNavbarBackground = (isDark: boolean) =>
  isDark ? "rgba(12, 15, 24, 0.92)" : "rgba(246, 248, 252, 0.96)";

export const shellShadow = (isDark: boolean) =>
  isDark ? "0 12px 40px rgba(0,0,0,0.35)" : "0 12px 40px rgba(15,23,42,0.08)";

export const appBackground = (theme: MantineTheme, isDark: boolean) =>
  isDark ? "#0b1020" : theme.colors.gray[0];
