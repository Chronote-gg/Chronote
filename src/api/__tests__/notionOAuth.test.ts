import { jest } from "@jest/globals";
import type { Express, RequestHandler } from "express";
import { registerNotionOAuthRoutes } from "../notionOAuth";
import { saveNotionConnectionFromCode } from "../../services/notionService";

let mockNotionEnabled = true;
let mockModeEnabled = true;
let mockDiscordOAuthEnabled = true;

jest.mock("../../services/configService", () => ({
  config: {
    frontend: { siteUrl: "http://localhost:5173" },
    get notion() {
      return {
        enabled: mockNotionEnabled,
        clientId: "notion-client-id",
        redirectUri: "http://localhost:3001/api/notion/callback",
      };
    },
    get mock() {
      return { enabled: mockModeEnabled };
    },
    get server() {
      return { oauthEnabled: mockDiscordOAuthEnabled };
    },
  },
}));

jest.mock("../../services/oauthRedirectService", () => ({
  resolveRedirectTarget: jest.fn((target: unknown, fallback: string) =>
    typeof target === "string" && target.startsWith("http://localhost:5173")
      ? target
      : fallback,
  ),
}));

jest.mock("../../services/notionService", () => ({
  buildNotionAuthorizationUrl: jest.fn(
    (state: string) =>
      `https://api.notion.com/v1/oauth/authorize?state=${state}`,
  ),
  saveNotionConnectionFromCode: jest.fn(),
}));

type CapturedRoutes = {
  connect: RequestHandler;
  callback: RequestHandler;
};

type MockSession = {
  notionOAuth?: {
    state: string;
    returnTo: string;
    createdAt: number;
  };
  save: (callback: (err?: Error) => void) => void;
};

const captureRoutes = () => {
  const handlers = new Map<string, RequestHandler>();
  const app = {
    get: jest.fn((path: string, ...routeHandlers: RequestHandler[]) => {
      const handler = routeHandlers[routeHandlers.length - 1];
      if (!handler) throw new Error(`Route ${path} is missing a handler.`);
      handlers.set(path, handler);
    }),
  };
  registerNotionOAuthRoutes(app as unknown as Express);
  const connect = handlers.get("/api/notion/connect");
  const callback = handlers.get("/api/notion/callback");
  if (!connect || !callback) throw new Error("Notion OAuth routes missing.");
  return { connect, callback } satisfies CapturedRoutes;
};

const createResponse = () => ({
  statusCode: 200,
  redirectUrl: "",
  jsonBody: undefined as unknown,
  redirect: jest.fn(function redirect(
    this: { redirectUrl: string },
    url: string,
  ) {
    this.redirectUrl = url;
    return this;
  }),
  status: jest.fn(function status(this: { statusCode: number }, code: number) {
    this.statusCode = code;
    return this;
  }),
  json: jest.fn(function json(this: { jsonBody: unknown }, body: unknown) {
    this.jsonBody = body;
    return this;
  }),
});

const createSession = (): MockSession => ({
  save: jest.fn((callback: (err?: Error) => void) => callback()),
});

type CallbackInput = {
  query: { state: string; code?: string; error?: string };
  authenticated: boolean;
  user?: { id: string };
};

const runCallback = async ({ query, authenticated, user }: CallbackInput) => {
  const { callback } = captureRoutes();
  const session = createSession();
  session.notionOAuth = {
    state: "expected-state",
    returnTo: "http://localhost:5173/library",
    createdAt: Date.now(),
  };
  const response = createResponse();
  await callback(
    {
      query,
      session,
      ...(user ? { user } : {}),
      isAuthenticated: () => authenticated,
    } as never,
    response as never,
    jest.fn(),
  );
  return { session, response };
};

const signedInCallback = (): CallbackInput => ({
  query: { state: "expected-state", code: "oauth-code" },
  authenticated: true,
  user: { id: "user-1" },
});

const expectCallbackError = async (input: CallbackInput, error: string) => {
  const { session, response } = await runCallback(input);
  expect(saveNotionConnectionFromCode).not.toHaveBeenCalled();
  expect(session.notionOAuth).toBeUndefined();
  expect(session.save).toHaveBeenCalledTimes(1);
  expect(response.redirectUrl).toBe(
    `http://localhost:5173/library?notion_error=${error}`,
  );
};

describe("Notion OAuth routes", () => {
  beforeEach(() => {
    mockNotionEnabled = true;
    mockModeEnabled = true;
    mockDiscordOAuthEnabled = true;
    jest.mocked(saveNotionConnectionFromCode).mockClear();
    jest.mocked(saveNotionConnectionFromCode).mockResolvedValue({} as never);
  });

  it("stores OAuth state before redirecting to Notion", async () => {
    const { connect } = captureRoutes();
    const session = createSession();
    const response = createResponse();

    await connect(
      {
        query: { redirect: "http://localhost:5173/meetings/meeting-1" },
        originalUrl: "/api/notion/connect",
        session,
        isAuthenticated: () => true,
      } as never,
      response as never,
      jest.fn(),
    );

    expect(session.notionOAuth?.state).toHaveLength(43);
    expect(session.notionOAuth?.returnTo).toBe(
      "http://localhost:5173/meetings/meeting-1",
    );
    expect(response.redirectUrl).toContain(
      "https://api.notion.com/v1/oauth/authorize",
    );
    expect(response.redirectUrl).toContain(
      `state=${session.notionOAuth?.state}`,
    );
  });

  it("rejects callbacks with invalid state", async () => {
    await expectCallbackError(
      {
        query: { state: "wrong-state", code: "oauth-code" },
        authenticated: true,
      },
      "invalid_state",
    );
  });

  it("saves a Notion connection after a valid callback", async () => {
    const { session, response } = await runCallback(signedInCallback());

    expect(saveNotionConnectionFromCode).toHaveBeenCalledWith({
      userId: "user-1",
      code: "oauth-code",
    });
    expect(session.notionOAuth).toBeUndefined();
    expect(response.redirectUrl).toBe(
      "http://localhost:5173/library?notion_connected=1",
    );
  });

  it("rejects callbacks when Notion is not configured", async () => {
    mockNotionEnabled = false;
    await expectCallbackError(signedInCallback(), "not_configured");
  });

  it("clears callback state when Discord OAuth is not available", async () => {
    mockModeEnabled = false;
    mockDiscordOAuthEnabled = false;
    await expectCallbackError(signedInCallback(), "oauth_disabled");
  });

  it("reports expired authentication separately from missing code", async () => {
    await expectCallbackError(
      {
        query: { state: "expected-state", code: "oauth-code" },
        authenticated: false,
      },
      "auth_required",
    );
  });

  it.each([
    {
      name: "checks state before reporting provider errors",
      query: { state: "wrong-state", error: "access_denied" },
      error: "invalid_state",
    },
    {
      name: "returns the provider error before checking for a code",
      query: { state: "expected-state", error: "access_denied" },
      error: "access_denied",
    },
    {
      name: "preserves an empty provider error",
      query: { state: "expected-state", error: "" },
      error: "",
    },
    {
      name: "reports a missing code before checking authentication",
      query: { state: "expected-state" },
      error: "missing_code",
    },
  ])("$name", async ({ query, error }) => {
    await expectCallbackError({ query, authenticated: false }, error);
  });
});
