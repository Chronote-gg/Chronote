import {
  insertReference,
  referenceAt,
  referenceRanges,
  referenceText,
  suggestions,
  type Reference,
} from "./references";

const options: Reference[] = [
  { kind: "#", name: "release-notes" },
  { kind: "#", name: "release" },
  { kind: "#", name: "incident-release" },
  { kind: "@", name: "Renée Martin", handle: "ren" },
];

test("matches only a token at the caret and preserves surrounding punctuation", () => {
  expect(referenceAt("hello@example", 13)).toBeNull();
  expect(referenceAt("task#1", 6)).toBeNull();
  const text = "In #relase, yesterday";
  const range = referenceAt(text, 6);
  expect(range).toEqual({ kind: "#", query: "re", start: 3, end: 10 });
  expect(insertReference(text, range!, "#release", true)).toEqual({
    text: "In #release, yesterday",
    caret: 11,
  });
  expect(insertReference("hello", { start: 5, end: 5 }, "@", false)).toEqual({
    text: "hello @",
    caret: 7,
  });
});

test("orders exact, prefix and word matches, tolerating missing accents and small typos", () => {
  const matches = (text: string) =>
    suggestions(options, referenceAt(text, text.length)).map(referenceText);
  expect(matches("#release")).toEqual([
    "#release",
    "#release-notes",
    "#incident-release",
  ]);
  expect(matches("#relese")).toContain("#release");
  expect(matches("@renee m")).toEqual(["@ren"]);
  expect(matches("@ma")).toEqual(["@ren"]);
  expect(matches("none")).toEqual([]);
});

test("highlights complete multi-word and punctuated labels, skipping prefixes and emails", () => {
  const text = "In #Tabletop Voice, @Alex [QA] saw #Tabletop-rules. a@Alex";
  const ranges = referenceRanges(text, [
    { kind: "#", name: "Tabletop" },
    { kind: "#", name: "Tabletop Voice" },
    { kind: "@", name: "Alex [QA]" },
    { kind: "@", name: "Alex" },
  ]);
  expect(ranges.map(({ start, end }) => text.slice(start, end))).toEqual([
    "#Tabletop Voice",
    "@Alex [QA]",
  ]);
});
