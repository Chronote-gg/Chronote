import type { Locator, Page } from "@playwright/test";
import { expandConfigGroup } from "./expandGroup";
import { testIds } from "./testIds";

export class AdminConfigPage {
  constructor(private readonly page: Page) {}

  root(): Locator {
    return this.page.getByTestId(testIds.adminConfig.page);
  }

  publishButton(): Locator {
    return this.page.getByTestId(testIds.adminConfig.publish);
  }

  refreshButton(): Locator {
    return this.page.getByTestId(testIds.adminConfig.refresh);
  }

  entryByKey(key: string): Locator {
    return this.page.getByTestId(`admin-config-entry-${key}`);
  }

  expandGroup(label: string): Promise<void> {
    return expandConfigGroup(this.root(), label);
  }

  async waitForLoaded(entryKey?: string): Promise<void> {
    await this.root().waitFor({ state: "visible" });
    if (entryKey) {
      await this.entryByKey(entryKey).waitFor({ state: "visible" });
    } else {
      await this.page
        .locator('[data-testid^="admin-config-entry-"]')
        .first()
        .waitFor({ state: "visible" });
    }
  }
}
