import chronote from "@bitrate-labs/design-system/brands/chronote";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  SegmentedControl,
  Tabs,
  Input,
  ThemeIcon,
  createTheme,
  defaultVariantColorsResolver,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from "@mantine/core";
import { uiRadii } from "./uiTokens";

const brand: MantineColorsTuple = [
  "#edf0ff",
  "#dee3ff",
  "#c4cbff",
  "#a6adff",
  "#8a8fff",
  chronote.dark.primary,
  chronote.light.primary,
  "#4c52d4",
  "#3f44aa",
  "#343b84",
];
const accent: MantineColorsTuple = [
  "#e6fcff",
  "#c5f6ff",
  "#99e9f2",
  "#66d9e8",
  "#3bc9db",
  "#22b8cf",
  "#15aabf",
  "#1098ad",
  "#0c8599",
  "#0b7285",
];

function palette(colors: typeof chronote.light | typeof chronote.dark) {
  return {
    "--mantine-color-body": colors.background,
    "--mantine-color-text": colors.foreground,
    "--mantine-color-dimmed": colors.mutedForeground,
    "--mantine-color-placeholder": colors.mutedForeground,
    "--mantine-color-error": colors.destructive,
    "--mantine-color-anchor": colors.primaryText,
    "--mantine-color-brand-text": colors.primaryText,
    "--mantine-primary-color-contrast": colors.primaryForeground,
    "--chronote-panel": colors.card,
    "--chronote-border": colors.border,
    "--chronote-input": colors.input,
    "--chronote-focus": colors.ring,
  };
}

export const cssVariablesResolver = (() => ({
  variables: {},
  light: {
    ...palette(chronote.light),
    "--chronote-gradient-end": "var(--mantine-color-violet-7)",
  },
  dark: {
    ...palette(chronote.dark),
    "--mantine-color-brand-filled-hover": chronote.dark.primaryText,
    "--chronote-gradient-end": "var(--mantine-color-violet-4)",
  },
})) satisfies CSSVariablesResolver;

export const theme = createTheme({
  fontFamily: chronote.font.sans,
  fontFamilyMonospace: chronote.font.mono,
  respectReducedMotion: true,
  fontSizes: {
    xs: "var(--bl-text-xs)",
    sm: "var(--bl-text-sm)",
    md: "var(--bl-text-base)",
    lg: "var(--bl-text-lg)",
    xl: "var(--bl-text-xl)",
  },
  spacing: {
    xs: "calc(2.5 * var(--bl-spacing))",
    sm: "calc(3 * var(--bl-spacing))",
    md: "calc(4 * var(--bl-spacing))",
    lg: "calc(5 * var(--bl-spacing))",
    xl: "calc(8 * var(--bl-spacing))",
  },
  radius: {
    md: "var(--bl-control-radius)",
    lg: "var(--bl-panel-radius)",
  },
  shadows: {
    xs: "var(--bl-shadow-xs)",
    sm: "var(--bl-shadow-sm)",
    md: "var(--bl-shadow-md)",
    lg: "var(--bl-shadow-lg)",
  },
  variantColorResolver(input) {
    if (input.color !== "brand") return defaultVariantColorsResolver(input);
    if (
      input.variant === "gradient" &&
      (input.gradient?.from ?? input.theme.defaultGradient.from) === "brand" &&
      (input.gradient?.to ?? input.theme.defaultGradient.to) === "violet"
    ) {
      return {
        ...defaultVariantColorsResolver({
          ...input,
          gradient: {
            ...input.gradient,
            from: "brand",
            to: "var(--chronote-gradient-end, var(--mantine-color-violet-7))",
          },
        }),
        color: "var(--mantine-primary-color-contrast)",
      };
    }
    const colors = defaultVariantColorsResolver(input);
    return input.variant === "filled"
      ? { ...colors, color: "var(--mantine-primary-color-contrast)" }
      : colors;
  },
  headings: {
    fontFamily: chronote.font.display,
    fontWeight: "600",
  },
  primaryColor: "brand",
  primaryShade: { light: 6, dark: 5 },
  defaultRadius: uiRadii.base,
  defaultGradient: { from: "brand", to: "violet", deg: 135 },
  colors: {
    brand,
    accent,
  },
  components: {
    Button: Button.extend({
      defaultProps: {
        radius: uiRadii.control,
      },
    }),
    ActionIcon: ActionIcon.extend({
      defaultProps: {
        radius: uiRadii.control,
        variant: "outline",
      },
    }),
    Card: Card.extend({
      defaultProps: {
        radius: uiRadii.surface,
        withBorder: true,
        shadow: "sm",
      },
    }),
    Badge: Badge.extend({
      defaultProps: {
        radius: uiRadii.badge,
      },
    }),
    Input: Input.extend({
      defaultProps: {
        radius: uiRadii.control,
      },
    }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: {
        radius: uiRadii.control,
      },
    }),
    ThemeIcon: ThemeIcon.extend({
      defaultProps: {
        radius: uiRadii.icon,
      },
    }),
    Alert: Alert.extend({
      defaultProps: {
        radius: uiRadii.control,
      },
    }),
    Tabs: Tabs.extend({
      defaultProps: {
        variant: "pills",
      },
    }),
  },
});
