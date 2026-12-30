import { jest } from "@jest/globals";
import { buildQueryState } from "./trpcState";

export const emptyMeetingBrowse = {
  useInfiniteQuery: () => ({
    ...buildQueryState({
      pages: [
        {
          meetings: [],
          hasMore: false,
          discoveryComplete: true,
          nextCursor: null,
        },
      ],
    }),
    isSuccess: true,
    hasNextPage: false,
    fetchNextPage: jest.fn(),
  }),
  useQuery: () => ({
    ...buildQueryState(undefined),
    isSuccess: false,
    isFetchedAfterMount: false,
  }),
};
