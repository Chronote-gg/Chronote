import { expect, type Page } from "@playwright/test";

function errorResponse(status: 401 | 502) {
  const unauthorized = status === 401;
  return {
    error: {
      message: unauthorized ? "Sign in again" : "Temporarily unavailable",
      code: unauthorized ? -32001 : -32603,
      data: {
        code: unauthorized ? "UNAUTHORIZED" : "BAD_GATEWAY",
        httpStatus: status,
        reason: unauthorized ? "DISCORD_GRANT_REQUIRED" : null,
      },
    },
  };
}

export async function mockAsk(
  page: Page,
  submissionFails = false,
  existingConversation = false,
  recentHistory = false,
) {
  await page.route("**/api/csrf-token", (route) =>
    route.fulfill({ json: { csrfToken: "test-only-csrf" } }),
  );
  const conversation = {
    id: "preview-chat",
    title: "Preview question",
    summary: "Preview answer",
    createdAt: "2026-11-17T00:00:00Z",
    updatedAt: "2026-11-17T00:00:00Z",
    visibility: "private",
  };
  const messages = [
    {
      id: "preview-user",
      role: "user",
      text: "Preview question",
      createdAt: conversation.createdAt,
    },
    {
      id: "preview-answer",
      role: "chronote",
      text: "Preview answer",
      createdAt: conversation.createdAt,
    },
  ];
  const data: Record<string, unknown> = {
    "auth.me": { id: "ask-preview-user", username: "Preview", avatar: null },
    "servers.listEligible": {
      guilds: [{ id: "example", name: "Engineering HQ", canManage: true }],
    },
    "servers.channels": { voiceChannels: [], textChannels: [] },
    "ask.references": {
      channels: ["general", "general-notes"],
      people: ["Example Person"],
    },
    "meetings.myList": {
      meetings: [],
      hasMore: false,
      discoveryComplete: true,
    },
    "ask.settings": {
      agentEnabled: !recentHistory,
      searchEnabled: !recentHistory,
      askMembersEnabled: true,
      askSharingPolicy: "server",
    },
    "ask.listConversations": {
      conversations: existingConversation
        ? [{ ...conversation, serverId: "all" }]
        : [],
    },
    "ask.contextAccess": ["planning", "team", "launch", "older"],
    "ask.startingContext": {
      coverage: {
        status: "ready",
        semanticStatus: "ready",
        ranking: "authorized_partition_order",
      },
      count: 8,
      notesCount: 6,
      meetings: [
        {
          id: "planning",
          title: "Product planning",
          timestamp: "2026-11-16T14:00:00Z",
        },
        {
          id: "team",
          title: "Weekly team catch-up",
          timestamp: "2026-11-15T14:00:00Z",
        },
        {
          id: "launch",
          title: "Launch review",
          timestamp: "2026-11-14T14:00:00Z",
        },
      ],
    },
    "ask.ask": {
      conversationId: conversation.id,
      answer: "Preview answer",
      conversation,
      messages,
    },
    "ask.startRun": {
      runId: "preview-run",
      requestId: "preview-request",
      status: "completed",
      text: "Preview answer",
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      result: {
        conversationId: conversation.id,
        answer: "Preview answer",
        conversation,
        messages,
      },
      conversationId: conversation.id,
      answer: "Preview answer",
      conversation,
      messages,
    },
    "ask.searchMeetings": {
      hits: [
        {
          meeting: { serverId: "example", id: "older" },
          title: "Earlier planning",
          startedAt: "2025-01-01T14:00:00Z",
        },
      ],
      nextCursor: null,
      coverage: { status: "partial", semanticStatus: "partial" },
    },
    "ask.getConversation": { conversation, messages },
  };
  const failures = new Map<string, 401 | 502>();
  function response(path: string) {
    const status = failures.get(path);
    if (status) {
      failures.delete(path);
      return errorResponse(status);
    }
    if (submissionFails && path === "ask.startRun")
      return {
        error: {
          message: "Preview: question could not be sent",
          code: -32603,
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
        },
      };
    return { result: { data: data[path] ?? null } };
  }
  await page.route("**/trpc/**", async (route) => {
    const paths = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/trpc/")[1],
    ).split(",");
    if (
      paths.includes("ask.startRun") &&
      new URL(page.url()).pathname.endsWith("/ask")
    )
      expect(Object.values(route.request().postDataJSON())[0]).toMatchObject({
        contextMeetingIds: ["planning"],
      });
    await route.fulfill({
      status: paths.length === 1 ? failures.get(paths[0]) : undefined,
      json: paths.map(response),
    });
  });
  return {
    completedRun: data["ask.startRun"],
    failOnce(path: string, status: 401 | 502 = 502) {
      failures.set(path, status);
    },
    setData(path: string, value: unknown) {
      data[path] = value;
    },
    showMixedHistory(serverName = "Engineering HQ", title = "Release review") {
      conversation.title = title;
      messages[0].text = title;
      data["servers.listEligible"] = {
        guilds: [
          { id: "example", name: serverName, canManage: true },
          { id: "club", name: "Lantern Club", canManage: false },
        ],
      };
      data["ask.listConversations"] = {
        conversations: [
          {
            ...conversation,
            serverId: "example",
            summary: "Two issues are still open.",
          },
          {
            ...conversation,
            serverId: "all",
            title: "Next playtest",
            summary: "Friday at noon.",
          },
          {
            ...conversation,
            serverId: "club",
            title: "What happened in Session 13?",
            summary: "The party went back to the vault.",
            visibility: "server",
          },
          {
            ...conversation,
            serverId: "example",
            id: "notes",
            title:
              "Where did we land on keyboard navigation for the new sidebar?",
            summary: "Keep the shortcut and update the help menu.",
          },
        ],
      };
    },
    queueAnswer(question: string) {
      const completed = data["ask.startRun"];
      data["ask.startRun"] = {
        runId: "preview-run",
        requestId: "preview-request",
        conversationId: conversation.id,
        question,
        status: "queued",
        text: "",
      };
      return (
        "event: connected\ndata: {}\n\ndata: " +
        JSON.stringify(completed) +
        "\n\nevent: return\ndata: \n\n"
      );
    },
    setQuestion(text: string, title = text) {
      conversation.title = title;
      messages[0].text = text;
    },
    setAnswer(text: string) {
      messages[1].text = text;
    },
    revokeContext() {
      data["ask.contextAccess"] = [];
      data["ask.startingContext"] = {
        coverage: { status: "ready" },
        meetings: [],
      };
    },
  };
}
