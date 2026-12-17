/** @jest-environment node */

import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import express from "express";
import { resetMcpOAuthMemoryRepository } from "../../repositories/mcpOAuthRepository";
import {
  getMcpIssuer,
  getMcpResourceUrl,
  grantMcpOAuthConsent,
  registerMcpOAuthClient,
} from "../../services/mcpOAuthService";
import { closeServer, listenApiServer } from "../../testSupport/apiServer";
import { registerMcpOAuthSessionRoutes } from "../mcpOAuth";

const redirectUri = "http://localhost:8787/callback";
const userId = "user-1";

const authorize = async ({
  authenticated = true,
  hasConsent = false,
  query = {},
}: {
  authenticated?: boolean;
  hasConsent?: boolean;
  query?: Record<string, string>;
} = {}) => {
  const { clientId } = await registerMcpOAuthClient({
    redirect_uris: [redirectUri],
  });
  if (hasConsent) {
    await grantMcpOAuthConsent({ clientId, userId, scopes: ["meetings:read"] });
  }
  const session: {
    mcpAuthorizeRedirect?: string;
    mcpConsentNonce?: string;
    save: (callback: () => void) => void;
  } = { save: jest.fn((callback: () => void) => callback()) };
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, {
      session,
      isAuthenticated: () => authenticated,
      user: authenticated ? { id: userId } : undefined,
    });
    next();
  });
  registerMcpOAuthSessionRoutes(app);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: "test-challenge",
    code_challenge_method: "S256",
    scope: "meetings:read",
    resource: getMcpResourceUrl(),
    state: "test-state",
    ...query,
  });
  const path = `/oauth/authorize?${params}`;
  const { server, baseUrl } = listenApiServer(app);
  try {
    const response = await fetch(baseUrl + path, { redirect: "manual" });
    return {
      session,
      path,
      status: response.status,
      location: response.headers.get("location"),
      body: await response.text(),
    };
  } finally {
    await closeServer(server);
  }
};

describe("MCP authorization route", () => {
  beforeEach(() => {
    resetMcpOAuthMemoryRepository();
  });

  test("reports a missing required parameter locally before looking up the client", async () => {
    const result = await authorize({
      query: { client_id: "unknown", resource: "" },
    });
    expect(result.status).toBe(400);
    expect(result.location).toBeNull();
    expect(JSON.parse(result.body)).toEqual({
      error: "invalid_request",
      error_description: "Missing required authorization parameter.",
    });
  });

  test("reports an unregistered redirect locally", async () => {
    const result = await authorize({
      query: { redirect_uri: "http://localhost:8787/other" },
    });
    expect(result.status).toBe(400);
    expect(result.location).toBeNull();
    expect(JSON.parse(result.body)).toEqual({
      error: "invalid_request",
      error_description: "Redirect URI does not match the registered client.",
    });
  });

  test("sends a response type error and state to the verified redirect before login", async () => {
    const result = await authorize({
      authenticated: false,
      query: { response_type: "token" },
    });
    expect(result.status).toBe(302);
    expect(result.location).toBe(
      redirectUri +
        "?error=unsupported_response_type&error_description=Only+code+response+type+is+supported.&state=test-state",
    );
    expect(result.session.save).not.toHaveBeenCalled();
  });

  test("saves the complete authorization URL before redirecting to Discord", async () => {
    const result = await authorize({ authenticated: false });
    expect(result.status).toBe(302);
    expect(result.location).toBe("/auth/discord");
    expect(result.session.mcpAuthorizeRedirect).toBe(
      getMcpIssuer() + result.path,
    );
    expect(result.session.save).toHaveBeenCalledTimes(1);
  });

  test("saves a pending nonce and asks for consent when no grant exists", async () => {
    const result = await authorize();
    expect(result.status).toBe(200);
    expect(result.location).toBeNull();
    expect(result.session.mcpConsentNonce).toBeTruthy();
    expect(result.session.save).toHaveBeenCalledTimes(1);
    expect(result.body).toContain("Authorize Chronote MCP");
    expect(result.body).toContain('name="consent_token"');
  });

  test("redirects with code and state for previously granted scopes", async () => {
    const result = await authorize({ hasConsent: true });
    expect(result.status).toBe(302);
    const location = new URL(result.location ?? "");
    expect(location.origin + location.pathname).toBe(redirectUri);
    expect(location.searchParams.get("code")).toBeTruthy();
    expect(location.searchParams.get("state")).toBe("test-state");
    expect(result.session.save).not.toHaveBeenCalled();
  });
});
