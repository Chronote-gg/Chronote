import { beforeEach, afterEach, expect } from "@jest/globals";
import crypto from "node:crypto";
import express from "express";
import http from "node:http";
import { promisify } from "node:util";
import { registerDesktopRoutes } from "../../src/api/desktop";
import { _resetRateLimitState } from "../../src/trpc/rateLimitMiddleware";
import type { PersonalMediaUploadIntent } from "../../src/services/personalMediaUploadService";
import { registerMockStorageRoutes } from "../../src/api/mockStorage";
import { resetDesktopAuthMemoryRepository } from "../../src/repositories/desktopAuthRepository";
import { resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";

export type TokenResponse = {
  access_token: string;
  refresh_token: string;
  scope: string;
  user: {
    id: string;
    username: string;
    avatar: string | null;
  };
};

const originalMockEnabled = Object.getOwnPropertyDescriptor(
  config.mock,
  "enabled",
);
const originalPublicBaseUrl = Object.getOwnPropertyDescriptor(
  config.mcp,
  "publicBaseUrl",
);
export const mockDesktopUser = {
  id: "desktop-user-1",
  username: "Desktop Tester",
  avatar: null,
};

export const createServer = (options: { authenticated?: boolean } = {}) => {
  const authenticated = options.authenticated ?? true;
  const session: {
    oauthRedirect?: string;
    save: (callback: (error?: Error) => void) => void;
  } = {
    save: (callback) => callback(),
  };
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => {
    Object.assign(req, {
      session,
      isAuthenticated: () => authenticated,
      ...(authenticated ? { user: mockDesktopUser } : {}),
    });
    next();
  });
  registerDesktopRoutes(app);
  registerMockStorageRoutes(app);
  const server = app.listen(0);
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing desktop test server address");
  const { port } = address;
  return { app, server, baseUrl: `http://127.0.0.1:${port}`, session };
};

export const createDesktopServer = () => {
  const result = createServer();
  Object.defineProperty(config.mcp, "publicBaseUrl", {
    get: () => result.baseUrl,
    configurable: true,
  });
  return result;
};

export const closeServer = (server: http.Server) =>
  promisify(server.close.bind(server))();

export const readJson = async <T>(response: Response): Promise<T> =>
  (await response.json()) as T;

export const expectSuccess = async (response: Response) => {
  if (response.ok) return;
  throw new Error(
    `Expected HTTP success but received ${response.status}: ${await response.text()}`,
  );
};

const createPkceChallenge = (codeVerifier: string) =>
  crypto.createHash("sha256").update(codeVerifier).digest("base64url");

const DEFAULT_DESKTOP_SCOPES =
  "profile:read personal_uploads:write meetings:read";

export const buildAuthorizeUrl = (
  baseUrl: string,
  redirectUri: string,
  scope = DEFAULT_DESKTOP_SCOPES,
) => {
  const codeVerifier = "A".repeat(64);
  const authorizeUrl = new URL(`${baseUrl}/api/desktop/auth/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set(
    "code_challenge",
    createPkceChallenge(codeVerifier),
  );
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("scope", scope);
  authorizeUrl.searchParams.set("state", "desktop-state");
  return { authorizeUrl, codeVerifier };
};

const CONSENT_PATH = "/api/desktop/auth/authorize/consent";

const extractConsentToken = (html: string) => {
  const match = html.match(/name="consent_token" value="([^"]+)"/);
  if (!match) throw new Error("Consent page did not contain a consent token.");
  return match[1];
};

export const requestDesktopConsent = async (
  baseUrl: string,
  redirectUri: string,
  scope?: string,
) => {
  const { authorizeUrl, codeVerifier } = buildAuthorizeUrl(
    baseUrl,
    redirectUri,
    scope,
  );
  const response = await fetch(authorizeUrl, { redirect: "manual" });
  await expectSuccess(response);
  return {
    consentToken: extractConsentToken(await response.text()),
    codeVerifier,
  };
};

export const submitDesktopConsent = async (
  baseUrl: string,
  consentToken: string,
  decision: string,
) =>
  fetch(`${baseUrl}${CONSENT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ consent_token: consentToken, decision }),
    redirect: "manual",
  });

export const authorizeDesktopToken = async (
  baseUrl: string,
  scope?: string,
) => {
  const redirectUri = "http://127.0.0.1:49152/auth/callback";
  const { consentToken, codeVerifier } = await requestDesktopConsent(
    baseUrl,
    redirectUri,
    scope,
  );

  const authorizeResponse = await submitDesktopConsent(
    baseUrl,
    consentToken,
    "approve",
  );
  expect(authorizeResponse.status).toBe(302);
  const callbackUrl = new URL(authorizeResponse.headers.get("location") ?? "");
  expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
  expect(callbackUrl.searchParams.get("state")).toBe("desktop-state");
  expect(callbackUrl.searchParams.get("error")).toBeNull();

  const tokenResponse = await fetch(`${baseUrl}/api/desktop/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code: callbackUrl.searchParams.get("code"),
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  await expectSuccess(tokenResponse);
  return readJson<TokenResponse>(tokenResponse);
};

export async function sendMediaForm(
  upload: PersonalMediaUploadIntent["upload"],
  contentType: string,
  fileName: string,
  body: Buffer,
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields))
    form.set(name, value);
  form.set(
    "file",
    new Blob([new Uint8Array(body)], { type: contentType }),
    fileName,
  );
  const response = await fetch(upload.url, { method: "POST", body: form });
  expect(response.status).toBe(204);
}

export function useDesktopApiFixtures() {
  beforeEach(() => {
    resetMockStore();
    resetDesktopAuthMemoryRepository();
    Object.defineProperty(config.mock, "enabled", {
      get: () => true,
      configurable: true,
    });
  });

  afterEach(() => {
    _resetRateLimitState();
    resetMockStore();
    resetDesktopAuthMemoryRepository();
    if (originalMockEnabled) {
      Object.defineProperty(config.mock, "enabled", originalMockEnabled);
    }
    if (originalPublicBaseUrl) {
      Object.defineProperty(config.mcp, "publicBaseUrl", originalPublicBaseUrl);
    }
  });
}
