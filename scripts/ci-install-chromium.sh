#!/usr/bin/env bash
set -euo pipefail

# Storybook and Linux E2E use headless Chromium. Windows owns visual baselines.
probe() {
  # A stuck browser shutdown must also reach the repair step.
  timeout -k 5s 60s node --input-type=module -e '
    import { chromium } from "@playwright/test";
    const browser = await chromium.launch({ timeout: 15000 });
    try {
      const page = await browser.newPage();
      await page.setContent("<button>Continue</button>");
      await page.screenshot({ timeout: 5000 });
    } finally {
      await browser.close();
    }
  '
}

if yarn playwright install --only-shell chromium && probe; then
  exit 0
fi

echo "::warning::Chromium setup failed. Retrying with Playwright system dependencies."
yarn playwright install --with-deps --only-shell chromium
probe
