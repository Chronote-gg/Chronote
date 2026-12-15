import type { Config } from "@jest/types";
import base from "./jest.config.ts";

const config: Config.InitialOptions = {
  ...base,
  collectCoverageFrom: [
    "src/api/desktop.ts",
    "src/api/desktopMeetings.ts",
    "src/api/desktopMeetingEdits.ts",
    "src/api/desktopMeetingSearch.ts",
    "src/api/desktopActions.ts",
    "src/api/desktopAccess.ts",
    "src/api/desktopAsk.ts",
    "src/api/desktopCorrections.ts",
    "src/api/desktopSharing.ts",
    "src/types/desktopActions.ts",
    "src/services/desktopAuthService.ts",
    "src/repositories/desktopAuthRepository.ts",
    "src/types/desktopAuth.ts",
  ],
  coverageDirectory: "coverage/desktop",
  coverageProvider: "v8",
  coverageThreshold: {
    global: {
      statements: 90,
      branches: 80,
      functions: 80,
      lines: 90,
    },
  },
  testPathIgnorePatterns: ["/node_modules/", "/dist/", "/build/", "/test/e2e/"],
};

export default config;
