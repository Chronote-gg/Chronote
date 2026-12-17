import type { Locator } from "@playwright/test";

export async function expandConfigGroup(root: Locator, label: string) {
  const control = root.getByRole("button", { name: label }).first();
  if (
    (await control.count()) &&
    (await control.getAttribute("aria-expanded")) !== "true"
  ) {
    await control.click();
  }
}
