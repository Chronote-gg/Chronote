import { distance } from "fastest-levenshtein";

export type ReferenceKind = "#" | "@";
export type Reference = {
  kind: ReferenceKind;
  name: string;
  handle?: string;
};

export function referenceText(item: Reference) {
  return item.kind + (item.handle || item.name);
}

// Match literal Discord labels, including spaces and punctuation, longest first.
export function referenceRanges(text: string, items: readonly Reference[]) {
  const tokens = items.map(referenceText).sort((a, b) => b.length - a.length);
  const ranges: { start: number; end: number }[] = [];
  let end = 0;
  for (const { index } of text.matchAll(/[#@]/g)) {
    if (index < end || (index && !/[\s([{"“‘]/u.test(text[index - 1])))
      continue;
    const match = tokens.find(
      (token) =>
        text.startsWith(token, index) &&
        !/[\p{L}\p{M}\p{N}_-]/u.test(text[index + token.length] ?? ""),
    );
    if (!match) continue;
    end = index + match.length;
    ranges.push({ start: index, end });
  }
  return ranges;
}

export type Fragment = {
  kind: ReferenceKind;
  start: number;
  end: number;
  query: string;
};

const word = /[\p{L}\p{N}\p{M}_.'’-]/u;
const token =
  /(?:^|[\s([{"“‘])([#@])([\p{L}\p{N}\p{M}_.'’-]{0,64}(?: [\p{L}\p{N}\p{M}_'’-]{1,36})?)$/u;

export function referenceAt(
  text: string,
  caret: number | null,
): Fragment | null {
  if (caret === null) return null;
  const result = token.exec(text.slice(0, caret));
  if (!result || result[2].endsWith(".")) return null;
  const [, kind, query] = result;
  if (kind !== "#" && kind !== "@") return null;
  let end = caret;
  while (end < text.length && word.test(text[end])) end++;
  while (end > caret && text[end - 1] === ".") end--;
  return { kind, query, start: caret - query.length - 1, end };
}

const normalize = (value: string) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

function matchRank(value: string, query: string) {
  if (!query) return 0;
  const name = normalize(value);
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  const parts = name.split(/[\s_.-]+/);
  if (parts.some((part) => part.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  if (
    query.length >= 4 &&
    [0, 1, -1].some(
      (delta) => distance(query, name.slice(0, query.length + delta)) <= 1,
    )
  )
    return 4;
  return Infinity;
}

// Sources are supplied newest first. Equal matches keep that order.
export function suggestions(
  items: readonly Reference[],
  fragment: Fragment | null,
) {
  if (!fragment) return [];
  const query = normalize(fragment.query);
  return items
    .filter((item) => item.kind === fragment.kind)
    .map((item) => ({
      item,
      rank: Math.min(
        matchRank(item.name, query),
        item.handle ? matchRank(item.handle, query) : Infinity,
      ),
    }))
    .filter((row) => Number.isFinite(row.rank))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 12)
    .map((row) => row.item);
}

export function insertReference(
  text: string,
  range: Pick<Fragment, "start" | "end">,
  insert: string,
  complete: boolean,
) {
  const head = text.slice(0, range.start);
  const tail = text.slice(range.end);
  const prefix = head && !/[\s([{"“‘]$/u.test(head) ? " " : "";
  const spacer =
    complete && (!tail || !/^[\s.,!?:;)}\]]/.test(tail)) ? " " : "";
  const next = head + prefix + insert + spacer;
  return {
    text: next + tail,
    caret: next.length + Number(complete && tail[0] === " "),
  };
}
