import type {
  DesktopDelivery,
  DesktopMeeting,
  DesktopTimeline,
  DesktopTurn,
} from "../../src/types/desktopMeetings";

export type Example = DesktopMeeting & {
  notes: string;
  attendees: string[];
  turns: DesktopTurn[];
  chapters?: DesktopTimeline["chapters"];
  transcriptEnabled: boolean;
  audioAvailable: boolean;
  attended: boolean;
};

function speech(lines: [number, string, string][]): DesktopTurn[] {
  return lines.map(([offsetSeconds, speaker, text], index) => ({
    id: "line-" + index,
    type: "voice",
    time: new Date(offsetSeconds * 1000).toISOString().slice(14, 19),
    speaker,
    text,
    offsetSeconds,
  }));
}

const designReview = speech([
  [
    444,
    "Me",
    "Let’s start with the recording view. What should stay visible when the window gets smaller?",
  ],
  [
    451,
    "Speaker 1",
    "The timer and both audio meters. Last time I could see my mic moving, but I couldn’t tell if I was getting the call.",
  ],
  [
    461,
    "Speaker 2",
    "I’d keep the transcript front and center. If I miss a sentence, I want to scroll back without losing my place.",
  ],
  [472, "Me", "So we’ll stop following the conversation when you scroll up."],
  [479, "Speaker 1", "Right. Then give me one button to jump back to live."],
  [488, "Me", "What about notes? Would a separate tab work?"],
  [
    494,
    "Speaker 2",
    "Yes. Leave the text in the transcript while we’re talking, then put the finished notes in their own tab.",
  ],
  [
    507,
    "Speaker 1",
    "If the connection drops, can we see what’s still on the computer?",
  ],
  [
    516,
    "Me",
    "Let’s show the saved segments and keep retry next to the recording.",
  ],
  [
    527,
    "Speaker 2",
    "And make the stop button easy to reach when I’m looking at last week’s notes.",
  ],
  [
    536,
    "Me",
    "I’ll check the small window and the keyboard shortcuts before Friday.",
  ],
  [
    545,
    "Speaker 1",
    "I can take the offline test. I’ll try it with both inputs enabled.",
  ],
  [552, "Me", "Great. Let’s meet again on Friday and compare results."],
]);

const personal = "personal:user-visual";
const home = "Example studio";

export function studioData(now: number, team = "sample-studio") {
  const stamp = (days: number) => new Date(now - days * 86400000).toISOString();
  function meeting(
    title: string,
    days: number,
    override: Partial<Example>,
  ): Example {
    return {
      id: "personal#" + stamp(days),
      serverId: personal,
      serverName: "Personal",
      personal: true,
      attended: true,
      channelId: "personal",
      channelName: "Personal",
      title,
      timestamp: stamp(days),
      tags: [],
      status: "complete",
      duration: 1440,
      notes: "",
      turns: [],
      attendees: [],
      audioAvailable: true,
      transcriptEnabled: true,
      archived: false,
      ...override,
    };
  }
  const discord = {
    serverId: team,
    serverName: home,
    personal: false,
    channelId: "team",
    channelName: "Voice lounge",
  };
  const meetings: Example[] = [
    meeting("Community call", 0, {
      ...discord,
      id: "team#" + stamp(0),
      meetingId: "active-room",
      status: "in_progress",
      duration: 0,
      tags: ["Community"],
      attendees: ["Alex", "Sam"],
      turns: speech([
        [
          4,
          "Alex",
          "Thanks for joining. We’re choosing a venue for the summer showcase.",
        ],
        [
          12,
          "Sam",
          "The covered courtyard has a ramp and space for all three tables.",
        ],
        [19, "Alex", "Would the tables be available on Saturday morning?"],
        [
          27,
          "Sam",
          "There’s a delivery slot at nine. I’ll ask about power for the projector, too.",
        ],
      ]),
    }),
    meeting("Weekly planning", 1, {
      summary:
        "The team chose Friday for a small trial and set aside Thursday to review the checklist.",
      tags: ["Planning", "Design"],
      attendees: ["Alex", "Robin", "Jules"],
      notes:
        "## Decisions\n\n- Run a **small trial on Friday**.\n- Keep Thursday open for a dry run with the team.\n\n## Next steps\n\n- [ ] Alex will prepare the trial accounts.\n- [ ] Robin will review the checklist on Thursday.\n- [ ] Jules will collect feedback after the demo.\n\n## Open question\n\nDo the trial participants need an extra session next week?",
      turns: speech([
        [12, "Alex", "Let’s run the trial on Friday."],
        [
          20,
          "Robin",
          "I can review the checklist on Thursday. Let’s leave that afternoon free.",
        ],
        [45, "Jules", "I’ll collect feedback after the demo."],
        [
          60,
          "Alex",
          "I’ll prepare the trial accounts. We can offer another session if we need to.",
        ],
      ]),
    }),
    meeting("Showcase rehearsal", 3, {
      ...discord,
      id: "team#" + stamp(3),
      tags: ["Community"],
      duration: 2280,
      attendees: ["Robin", "Alex"],
      summary: "The rehearsal will start at 10 with a short sound check.",
      notes:
        "## Run of show\n\n1. Check both microphones.\n2. Open the courtyard doors.\n3. Walk through the introduction.\n\n## Next steps\n\nRobin will send the updated schedule.",
      turns: [
        {
          id: "join",
          time: "00:02",
          offsetSeconds: 2,
          speaker: "Robin",
          type: "presence",
          text: "Joined the voice channel.",
        },
        {
          id: "status",
          time: "00:03",
          offsetSeconds: 3,
          speaker: "Chronote",
          type: "bot",
          text: "Recording started.",
        },
        ...speech([
          [120, "Robin", "We should check both microphones together."],
          [128, "Alex", "Let’s start at ten."],
          [140, "Robin", "I’ll send the schedule over this afternoon."],
        ]),
        {
          id: "message",
          time: "02:30",
          offsetSeconds: 150,
          speaker: "Alex",
          type: "chat",
          text: "The room is reserved until noon.",
        },
        {
          id: "spoken",
          time: "02:35",
          offsetSeconds: 155,
          speaker: "Robin",
          type: "tts",
          text: "I have the spare cables.",
        },
      ],
    }),
    meeting("Design critique", 6, {
      tags: ["Design"],
      duration: 940,
      notes:
        "## Follow-up\n\nCheck the contrast of the smaller labels and test the page with a keyboard.",
      summary: "The smaller labels need a contrast check.",
      turns: speech([
        [3, "Me", "Can you read the label at this size?"],
        [12, "Speaker 1", "I would try a lighter color."],
      ]),
    }),
    meeting("Monthly review", 10, {
      ...discord,
      id: "team#" + stamp(10),
      duration: 3640,
      attended: false,
      notes: "## Summary\n\nThe next review will take place in four weeks.",
      transcriptEnabled: false,
      audioAvailable: false,
    }),
    meeting("First sketch", 30, {
      archived: true,
      tags: ["Design"],
      notes: "## Prototype\n\nStart with one always visible stop button.",
    }),
  ];
  const created = meeting("Design review", 0, {
    duration: 552,
    tags: ["Design"],
    summary:
      "Keep the timer, audio meters and stop control in reach in every layout.",
    notes:
      "## Decisions\n\n- Keep the **timer and both audio meters** visible while you read other meetings.\n- Pause automatic scrolling when someone scrolls back. Offer **Jump to live** to resume.\n- Put finished notes in their own tab after upload.\n\n## Next steps\n\n- [ ] Check the small window and keyboard shortcuts before Friday.\n- [ ] Test recording offline with both inputs enabled.\n\n## Follow-up\n\nCompare results on Friday.",
    turns: designReview,
  });
  return { meetings, created, servers: [{ id: team, name: home }] };
}

export type Scenario = {
  data: ReturnType<typeof studioData>;
  preview?: boolean;
  actions?: {
    approved?: boolean;
    policy?: "off" | "public" | "server";
    conflict?: boolean;
    denied?: "ask" | "chats" | "sharing" | "corrections";
    shareDenied?: boolean;
    chatPolicy?: "server" | "public" | "off";
    denyStatus?: boolean;
    failFollowup?: boolean;
    drop?: string[];
    expiry?: number;
    noChange?: boolean;
    holdWrite?: boolean;
    delivery?: DesktopDelivery[];
    holdAsk?: boolean;
    denyThread?: boolean;
    legacyAsk?: boolean;
  };
  signedIn?: boolean;
  interim?: boolean;
  localSpeech?: "missing" | "slow" | "ready";
  lostNetwork?: boolean;
  dropImportReceipt?: boolean;
  cancelFilePicker?: boolean;
  cancelSave?: boolean;
  cancelPlayback?: boolean;
  editAllowed?: boolean;
  cancelEdit?: boolean;
  conflict?: boolean;
  dropEditReceipt?: boolean;
  viewer?: boolean;
  personalShares?: { people: number; servers: number };
  paused?: boolean;
  pausedOnPoll?: boolean;
  longProcessing?: boolean;
  update?: string;
  readOnlyProfile?: boolean;
  playbackOffset?: number;
  playbackSample?: number[];
  allowAudio?: boolean;
  denyAudio?: boolean;
  silent?: boolean;
  pageSize?: number;
  searchDisabled?: boolean;
  holdServerLookup?: boolean;
  holdRecorderStatus?: boolean;
  holdSavedScan?: boolean;
  holdFirstApproval?: boolean;
  legacyRecording?: boolean;
  otherAccount?: boolean;
  filesOnly?: boolean;
  holdTransfer?: boolean;
  recorderUnavailable?: boolean;
};
