import type { AuthedProfile } from "../trpc/context";
import type {
  AskConversation,
  AskMessage,
  AskSharedConversation,
} from "../types/ask";

export function buildMockAskConversations(
  mockUser: AuthedProfile,
  baseNowMs: number,
  baseNowIso: string,
  sourceMeetingId?: string,
) {
  const askConversationsByKey = new Map<string, AskConversation[]>();
  const askMessagesByConversation = new Map<string, AskMessage[]>();
  const askSharesByGuild = new Map<string, AskSharedConversation[]>();
  const conversationId = "conv-mock-1";
  const conversationIdTwo = "conv-mock-2";
  const conversationIdThree = "conv-mock-3";
  const conversationKey = `USER#${mockUser.id}#GUILD#1249723747896918109`;
  const createdAt = baseNowIso;
  const updatedAt = baseNowIso;
  askConversationsByKey.set(conversationKey, [
    {
      id: conversationId,
      title: "Recap the last campaign session",
      summary:
        "We agreed to revisit the vault after the ranger's warning and set next steps.",
      createdAt,
      updatedAt,
    },
    {
      id: conversationIdTwo,
      title: "Loot split notes",
      summary:
        "Rin keeps the map, the party banks the gems, and we owe Ada a favor.",
      createdAt,
      updatedAt,
      visibility: "server",
      sharedAt: updatedAt,
      sharedByUserId: mockUser.id,
      sharedByTag: `${mockUser.username}#${mockUser.discriminator}`,
    },
    {
      id: conversationIdThree,
      title: "Old combat recap",
      summary: "Archived recap for a prior combat session.",
      createdAt,
      updatedAt,
      archivedAt: updatedAt,
      archivedByUserId: mockUser.id,
    },
  ]);
  askSharesByGuild.set("1249723747896918109", [
    {
      conversationId: conversationIdTwo,
      title: "Loot split notes",
      summary:
        "Rin keeps the map, the party banks the gems, and we owe Ada a favor.",
      updatedAt,
      sharedAt: updatedAt,
      ownerUserId: mockUser.id,
      ownerTag: `${mockUser.username}#${mockUser.discriminator}`,
    },
  ]);
  const basePairs = [
    [
      "What were the main decisions from the last session?",
      "The party decided to postpone the vault entry until they secure allies in town. The ranger's warning is now the top follow-up.",
    ],
    [
      "Did we lock in next session time?",
      "Yes. Sunday at 7pm in voice, with a quick recap for anyone who missed.",
    ],
    [
      "Who is taking the map update?",
      "Rin is posting the updated route and stash notes in #campaign-info.",
    ],
    [
      "Any open action items for me?",
      "Track the ward cooldown and confirm which seals reset at midnight.",
    ],
    [
      "What was the plan if the vault is still sealed?",
      "We switch to the sewer entrance and use Ada's key for the inner door.",
    ],
    [
      "What did we say about the missing scout?",
      "We agreed to ping the ranger's contact and avoid the western pass.",
    ],
    [
      "Summarize the party's goal in one sentence.",
      "Get inside the vault without triggering the ward while keeping the crew intact.",
    ],
    [
      "Did we settle the loot split?",
      "Yes. Gems are split evenly, and the relic goes to the party vault for now.",
    ],
    [
      "Any notes about the NPC Ada?",
      "Ada wants a favor in exchange for the map, and she does not trust the captain.",
    ],
    [
      "What should we review before next session?",
      "Ward timing, sewer layout, and the ranger's warning about the northern ridge.",
    ],
  ];
  const seededPairs = [
    ...basePairs,
    ...basePairs.map(([question, answer]) => [
      `${question} (follow-up)`,
      answer,
    ]),
  ];
  const seededMessages: AskMessage[] = [];
  const baseTime = baseNowMs - seededPairs.length * 6 * 60 * 1000;
  seededPairs.forEach(([question, answer], index) => {
    const questionTime = new Date(
      baseTime + index * 6 * 60 * 1000,
    ).toISOString();
    const answerTime = new Date(
      baseTime + index * 6 * 60 * 1000 + 30 * 1000,
    ).toISOString();
    seededMessages.push({
      id: `msg-${index * 2 + 1}`,
      role: "user",
      text: question,
      createdAt: questionTime,
    });
    seededMessages.push({
      id: `msg-${index * 2 + 2}`,
      role: "chronote",
      text: answer,
      createdAt: answerTime,
      sourceMeetingIds:
        index % 2 === 0 && sourceMeetingId ? [sourceMeetingId] : undefined,
    });
  });
  askMessagesByConversation.set(
    `${conversationKey}#${conversationId}`,
    seededMessages,
  );
  askMessagesByConversation.set(`${conversationKey}#${conversationIdTwo}`, [
    {
      id: "msg-21",
      role: "user",
      text: "Who took the emeralds?",
      createdAt,
    },
    {
      id: "msg-22",
      role: "chronote",
      text: "The party banked the emeralds in the guild vault and logged it in the recap.",
      createdAt: updatedAt,
    },
  ]);

  return { askConversationsByKey, askMessagesByConversation, askSharesByGuild };
}
