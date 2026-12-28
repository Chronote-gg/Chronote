import type { Reference } from "../ask/references";

type Line = [time: string, speaker: string, text: string];

export type SampleMeeting = {
  title: string;
  source: string;
  channel?: string;
  when: string;
  duration: string;
  recap: [string, string];
  next: [person: string, task: string];
  lines: Line[];
};

export const campaign: SampleMeeting = {
  title: "Session 14",
  source: "Lantern Club",
  channel: "campaign",
  when: "Yesterday",
  duration: "1 hr 26 min",
  recap: [
    "The brass key is under the tavern stairs.",
    "Get it before the ferry leaves.",
  ],
  next: ["Maya", "Keep the ferryman talking."],
  lines: [
    ["42:02", "Alex Chen", "Did anyone take the brass key?"],
    [
      "42:08",
      "Morgan Lee",
      "I left it under the third step of the tavern stairs.",
    ],
    ["42:14", "Riley Park", "We can grab it before the ferry leaves."],
    ["42:20", "Maya Ríos", "I’ll keep the ferryman talking."],
  ],
};

export const samples: SampleMeeting[] = [
  campaign,
  {
    title: "Weekly sync",
    source: "Sunset Club",
    channel: "events",
    when: "Friday",
    duration: "38 min",
    recap: [
      "Doors open at six on Friday.",
      "The courtyard is reserved until nine.",
    ],
    next: ["Sam", "Print the signs."],
    lines: [
      ["18:36", "Sam Quinn", "When should we open the doors?"],
      [
        "18:42",
        "Mina Patel",
        "Six on Friday. We have the courtyard until nine.",
      ],
    ],
  },
  {
    title: "Sound check",
    source: "Personal",
    when: "Thursday",
    duration: "22 min",
    recap: [
      "The handheld mic picked up the crowd.",
      "Use the headset for the talk.",
    ],
    next: ["Alex", "Pack a spare battery."],
    lines: [
      ["08:14", "Alex Chen", "The headset sounds cleaner."],
      ["08:20", "Alex Chen", "I’ll bring a spare battery for it."],
    ],
  },
  {
    title: "Session 13",
    source: "Lantern Club",
    channel: "campaign",
    when: "3 weeks ago",
    duration: "1 hr 12 min",
    recap: ["The bridge is guarded.", "The party will go through the mill."],
    next: ["Alex", "Bring a torch."],
    lines: [
      ["18:36", "Riley Park", "Are we going over the bridge?"],
      [
        "18:42",
        "Morgan Lee",
        "Take the tunnel under the mill. The bridge is guarded.",
      ],
      ["18:48", "Alex Chen", "I’ll light a torch."],
    ],
  },
  {
    title: "Map review",
    source: "Lantern Club",
    channel: "campaign-prep",
    when: "5 weeks ago",
    duration: "28 min",
    recap: ["Start at the docks.", "Morgan has a map of the harbor."],
    next: ["Noah", "Print the map."],
    lines: [
      ["09:06", "Maya Ríos", "Where should we start next time?"],
      [
        "09:12",
        "Morgan Lee",
        "Let’s start at the docks. I’ve got a map of the harbor.",
      ],
      ["09:18", "Noah Beck", "I can print it before we play."],
    ],
  },
  {
    title: "Game night",
    source: "Lantern Club",
    channel: "casual",
    when: "6 weeks ago",
    duration: "49 min",
    recap: ["The next game is on Friday.", "Morgan will host."],
    next: ["Miles", "Bring snacks."],
    lines: [
      ["19:36", "Riley Park", "Do we have a place to play on Friday?"],
      ["19:42", "Morgan Lee", "I can host on Friday. I’ve got the big table."],
      ["19:48", "Miles Hart", "I’ll bring the snacks."],
    ],
  },
];

const club = samples.filter((meeting) => meeting.source === campaign.source);
const handleOf = (name: string) => name.split(" ")[0].toLowerCase();

export const sampleReferences: Reference[] = [
  ...Array.from(
    new Set(club.flatMap((m) => (m.channel ? [m.channel] : []))),
    (name) => ({ kind: "#", name }) satisfies Reference,
  ),
  ...Array.from(
    new Set(club.flatMap((m) => m.lines.map(([, who]) => who))),
    (name) => ({ kind: "@", name, handle: handleOf(name) }) satisfies Reference,
  ),
];

export const starter = "What did @morgan say in #ca";

export function sampleExcerpt(question: string) {
  const text = question.toLowerCase();
  const channel = /(?:^|\s)#([\w-]+)/.exec(text)?.[1];
  const person = /(?:^|\s)@([\w.-]+)/.exec(text)?.[1];
  const named = club.find((m) => text.includes(m.title.toLowerCase()));
  const terms =
    text.replace(/[#@][\w.-]+/g, "").match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const candidates = club.filter(
    (m) => (!channel || channel === m.channel) && (!named || named === m),
  );
  const lines = candidates
    .flatMap((meeting) =>
      meeting.lines.map((line, index) => {
        const words = new Set(
          [line[2], index === 1 ? meeting.lines[0][2] : ""]
            .join(" ")
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu),
        );
        return {
          meeting,
          line,
          index,
          score: terms.filter((term) => words.has(term)).length,
        };
      }),
    )
    .filter(({ line }) => !person || handleOf(line[1]) === person);
  const match = lines.sort(
    (a, b) =>
      b.score - a.score || Number(b.index === 1) - Number(a.index === 1),
  )[0];
  return match && (person || channel || named || match.score) ? match : null;
}
