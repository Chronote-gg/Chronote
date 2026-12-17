import { describe, expect, test } from "@jest/globals";
import chronote from "@bitrate-labs/design-system/brands/chronote";
import {
  DEFAULT_THEME,
  defaultVariantColorsResolver,
  mergeMantineTheme,
} from "@mantine/core";
import { cssVariablesResolver, theme } from "../../src/frontend/theme";
import { uiRadii } from "../../src/frontend/uiTokens";

describe("theme", () => {
  const resolved = mergeMantineTheme(DEFAULT_THEME, theme);

  test("defines brand and accent palettes", () => {
    expect(resolved.colors.brand).toHaveLength(10);
    expect(resolved.colors.brand.slice(5, 7)).toEqual([
      chronote.dark.primary,
      chronote.light.primary,
    ]);
    expect(resolved.colors.accent).toHaveLength(10);
  });

  test("pairs primary actions with the active Chronote foreground", () => {
    const palette = cssVariablesResolver(resolved);
    const input = { color: "brand", theme: resolved };
    for (const variant of ["filled", "gradient"]) {
      const action = resolved.variantColorResolver({ ...input, variant });
      expect(action.color).toBe("var(--mantine-primary-color-contrast)");
    }
    for (const scheme of ["light", "dark"] as const) {
      expect(palette[scheme]["--mantine-primary-color-contrast"]).toBe(
        chronote[scheme].primaryForeground,
      );
      expect(palette[scheme]["--mantine-color-placeholder"]).toBe(
        chronote[scheme].mutedForeground,
      );
    }
    const danger = { ...input, color: "red", variant: "filled" };
    expect(resolved.variantColorResolver(danger)).toEqual(
      defaultVariantColorsResolver(danger),
    );
  });

  test("sets component default radii", () => {
    expect(theme.components?.Button?.defaultProps?.radius).toBe(
      uiRadii.control,
    );
    expect(theme.components?.Card?.defaultProps?.radius).toBe(uiRadii.surface);
    expect(theme.components?.Badge?.defaultProps?.radius).toBe(uiRadii.badge);
  });
});
