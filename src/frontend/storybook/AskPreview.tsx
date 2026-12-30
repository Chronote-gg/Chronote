import { useEffect, useRef, useState } from "react";
import { httpBatchLink } from "@trpc/client";
import { getQueryKey } from "@trpc/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { ALL_MEETINGS, askMeetingKey } from "../../types/ask";
import type { AskConversation } from "../../types/ask";
import Ask from "../pages/Ask";
import PortalHome from "../pages/PortalHome";
import PortalLayout from "../layouts/PortalLayout";
import { useGuildContext } from "../contexts/GuildContext";
import { trpc } from "../services/trpc";
import {
  AuthenticatedPreviewProviders,
  createPreviewQueryClient,
} from "./AuthenticatedPreviewProviders";

function PreviewServerSelection() {
  const { guilds, selectedGuildId, setSelectedGuildId } = useGuildContext();
  useEffect(() => {
    if (guilds.length && selectedGuildId !== "example")
      setSelectedGuildId("example");
  }, [guilds, selectedGuildId, setSelectedGuildId]);
  return <Outlet />;
}

function previewChats(
  scenario: string,
  base: AskConversation,
  scope: (path: string) => string | undefined,
  home: boolean,
) {
  if (home)
    return {
      conversations: [{ ...base, serverId: ALL_MEETINGS }],
      selected: base,
    };
  if (scenario !== "history") return { conversations: [], selected: base };
  const server = {
    ...base,
    serverId: "example",
    title: "Release review",
    summary: "Open issues for the next build.",
  };
  const account = {
    ...base,
    serverId: ALL_MEETINGS,
    title: "Next playtest",
    summary: "Friday at noon.",
  };
  return {
    conversations:
      scope("ask.listConversations") === ALL_MEETINGS
        ? [server, account]
        : [server],
    selected: scope("ask.getConversation") === "example" ? server : account,
  };
}

export function AskPreview({
  home = false,
  allMeetings = false,
  scenario = "ready",
  submissionFails = false,
  agentEnabled = true,
  searchEnabled = true,
}: {
  home?: boolean;
  allMeetings?: boolean;
  scenario?: "ready" | "empty" | "loading" | "error" | "no-notes" | "history";
  submissionFails?: boolean;
  agentEnabled?: boolean;
  searchEnabled?: boolean;
}) {
  const [queryClient] = useState(createPreviewQueryClient);
  const refreshingServers = useRef(false);
  const failNextCheck = useRef(false);
  async function previewAccess(paths: string[], settingsScope?: string) {
    if (settingsScope && failNextCheck.current) {
      failNextCheck.current = false;
      throw new Error("Preview: access check unavailable");
    }
    if (home && scenario === "loading" && settingsScope === "example") {
      // Resolve the selected server's settings while discovery is still pending.
      refreshingServers.current = true;
      void queryClient.resetQueries({
        queryKey: getQueryKey(trpc.servers.listEligible),
      });
    }
    const waitingOnServers =
      refreshingServers.current && paths.includes("servers.listEligible");
    if (waitingOnServers || paths.includes("ask.startingContext")) {
      if (scenario === "loading") await new Promise(() => {});
      if (scenario === "error")
        throw new Error("Preview: meeting list unavailable");
    }
  }

  const [client] = useState(() =>
    trpc.createClient({
      links: [
        httpBatchLink({
          url: "/trpc",
          maxItems: 1,
          fetch: async (url) => {
            const request = new URL(String(url), window.location.origin);
            const inputs: Record<string, { serverId?: string }> = JSON.parse(
              request.searchParams.get("input") ?? "{}",
            );
            const paths = request.pathname.split("/").at(-1)!.split(",");
            const scope = (path: string) =>
              inputs[paths.indexOf(path)]?.serverId;
            await previewAccess(paths, scope("ask.settings"));
            if (home && scenario === "error" && paths.includes("ask.startRun"))
              failNextCheck.current = true;
            if (submissionFails && paths.includes("ask.startRun"))
              throw new Error("Preview: question could not be sent");
            const conversation: AskConversation = {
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
            const { conversations, selected } = previewChats(
              scenario,
              conversation,
              scope,
              home,
            );
            messages[0].text = selected.title;
            messages[1].text = selected.summary;
            const source =
              scope("ask.startingContext") === ALL_MEETINGS
                ? "example"
                : undefined;
            const data: Record<string, unknown> = {
              "auth.me": {
                id: "story-user",
                username: "Preview",
                avatar: null,
              },
              "servers.listEligible": {
                guilds: [
                  { id: "example", name: "Engineering HQ", canManage: true },
                ],
              },
              "ask.settings": {
                agentEnabled,
                searchEnabled,
                askMembersEnabled: true,
                askSharingPolicy:
                  scope("ask.settings") === ALL_MEETINGS ? "off" : "server",
              },
              "meetings.myList": {
                meetings: [],
                hasMore: false,
                discoveryComplete: true,
              },
              "ask.references": { channels: [], people: [] },
              "ask.listConversations": { conversations },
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
              "ask.contextAccess": [
                "planning",
                "team",
                "launch",
                "old-planning",
              ].map((id) =>
                scope("ask.contextAccess") === ALL_MEETINGS
                  ? askMeetingKey({ serverId: "example", id })
                  : id,
              ),
              "ask.searchMeetings": {
                hits: [
                  {
                    meeting: { serverId: "example", id: "old-planning" },
                    title: "Earlier planning",
                    startedAt: "2025-01-01T14:00:00Z",
                  },
                ],
                nextCursor: null,
                coverage: { status: "partial" },
              },
              "ask.getConversation": { conversation: selected, messages },
              "ask.startingContext": {
                coverage: {
                  status: "ready",
                  semanticStatus: "ready",
                  ranking: "authorized_partition_order",
                },
                count: scenario === "empty" ? 0 : 8,
                notesCount:
                  scenario === "empty" || scenario === "no-notes" ? 0 : 6,
                meetings:
                  scenario === "empty" || scenario === "no-notes"
                    ? []
                    : [
                        {
                          serverId: source,
                          id: "planning",
                          title: "Product planning",
                          timestamp: "2026-11-16T14:00:00Z",
                        },
                        {
                          serverId: source,
                          id: "team",
                          title: "Weekly team catch-up",
                          timestamp: "2026-11-15T14:00:00Z",
                        },
                        {
                          serverId: source,
                          id: "launch",
                          title: "Launch review",
                          timestamp: "2026-11-14T14:00:00Z",
                        },
                      ],
              },
            };
            if (paths.some((path) => !(path in data)))
              throw new Error("Preview only: unsupported request");
            return new Response(
              JSON.stringify(
                paths.map((path) => ({ result: { data: data[path] } })),
              ),
              { headers: { "Content-Type": "application/json" } },
            );
          },
        }),
      ],
    }),
  );
  const [router] = useState(() => {
    localStorage.setItem("mn-selected-guild", "example");
    const root = createRootRoute({ component: Outlet });
    const portal = createRoute({
      getParentRoute: () => root,
      path: "portal",
      component: PortalLayout,
    });
    const dashboard = createRoute({
      getParentRoute: () => portal,
      path: "/",
      component: PortalHome,
    });
    const server = createRoute({
      getParentRoute: () => portal,
      path: "server/$serverId",
      component: PreviewServerSelection,
    });
    const ask = createRoute({
      getParentRoute: () => server,
      path: "ask",
      component: Ask,
      validateSearch: (search) => search,
    });
    const accountAsk = createRoute({
      getParentRoute: () => portal,
      path: "ask",
      component: Ask,
      validateSearch: (search) => search,
    });
    return createRouter({
      routeTree: root.addChildren([
        portal.addChildren([dashboard, accountAsk, server.addChildren([ask])]),
      ]),
      history: createMemoryHistory({
        initialEntries: [
          home
            ? "/portal"
            : allMeetings
              ? "/portal/ask"
              : "/portal/server/example/ask",
        ],
      }),
    });
  });
  return (
    <AuthenticatedPreviewProviders client={client} queryClient={queryClient}>
      <RouterProvider router={router} />
    </AuthenticatedPreviewProviders>
  );
}
