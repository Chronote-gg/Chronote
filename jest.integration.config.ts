import type { Config } from "@jest/types";

const endpoint = process.env.TEST_DYNAMODB_ENDPOINT;
if (!endpoint) throw new Error("TEST_DYNAMODB_ENDPOINT is required");
const url = new URL(endpoint);
if (
  !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  url.protocol !== "http:" ||
  url.username ||
  url.password
)
  throw new Error(
    "Integration tests require an explicit loopback HTTP endpoint",
  );

// Pin incidental SDK clients to the same validated loopback service endpoint.
process.env.AWS_ENDPOINT_URL_DYNAMODB = endpoint;
process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = "false";

// Never inherit real credentials, even when the host has an AWS profile.
process.env.AWS_ACCESS_KEY_ID = "dummy";
process.env.AWS_SECRET_ACCESS_KEY = "dummy";
delete process.env.AWS_SESSION_TOKEN;
process.env.AWS_REGION = "local";

const config: Config.InitialOptions = {
  preset: "ts-jest",
  transform: {
    // DIAGNOSTIC ONLY, do not merge: ts-jest wrapped to time each transform.
    "^.+\\.(ts|tsx)$": "<rootDir>/test/deployment/diagTransformer.cjs",
    "^.+\\.(js|jsx|mjs)$": "babel-jest",
  },
  transformIgnorePatterns: ["node_modules/(?!cockatiel/)"],
  testEnvironment: "node",
  setupFiles: ["<rootDir>/test/deployment/integrationSetup.ts"],
  // DIAGNOSTIC ONLY, do not merge.
  setupFilesAfterEnv: ["<rootDir>/test/deployment/integrationDiagnostics.ts"],
  testMatch: ["**/test/**/*.integration.test.ts"],
  testTimeout: 180000,
  collectCoverage: false,
};
export default config;
