#!/usr/bin/env bash
set -euo pipefail

# Storybook and Linux E2E use headless Chromium. Windows owns visual baselines.
probe() {
  node --input-type=module -e '
    import { chromium } from "playwright";
    const browser = await chromium.launch({ timeout: 15000 });
    await browser.close();
  '
}

if yarn playwright install --only-shell chromium && probe; then
  exit 0
fi

echo "::warning::Chromium setup failed. Retrying with Playwright system dependencies."
yarn playwright install --with-deps --only-shell chromium
probe
