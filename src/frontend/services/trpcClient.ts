import { httpBatchLink, httpSubscriptionLink, splitLink } from "@trpc/client";
import { buildApiUrl, withCsrfToken } from "./apiClient";
import { trpc } from "./trpc";
import { authRecoveryLink } from "./authRecovery";
import { responseTimingLink } from "./responseTiming";

const trpcUrl = buildApiUrl("/trpc");
const authenticatedFetch: typeof fetch = async (url, options) => {
  const requestInit = await withCsrfToken(options);
  return fetch(url, { ...requestInit, credentials: "include" });
};

export const trpcClient = trpc.createClient({
  links: [
    authRecoveryLink,
    responseTimingLink,
    splitLink({
      condition: (op) => op.type === "subscription",
      true: httpSubscriptionLink({
        url: trpcUrl,
        eventSourceOptions: { withCredentials: true },
      }),
      false: splitLink({
        condition: (op) =>
          [
            "ask.searchMeetings",
            "meetingAccess.preview",
            "meetingAccess.searchMembers",
          ].includes(op.path),
        true: httpBatchLink({
          url: trpcUrl,
          methodOverride: "POST",
          fetch: authenticatedFetch,
        }),
        // A batch waits for its slowest operation. Discovery must not hold up Ask.
        false: splitLink({
          condition: (op) =>
            [
              "ask.listConversations",
              "ask.settings",
              "meetings.myList",
              "servers.listEligible",
            ].includes(op.path),
          true: httpBatchLink({
            url: trpcUrl,
            fetch: authenticatedFetch,
            maxItems: 1,
          }),
          false: httpBatchLink({ url: trpcUrl, fetch: authenticatedFetch }),
        }),
      }),
    }),
  ],
});
