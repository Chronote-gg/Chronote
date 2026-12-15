import { useLayoutEffect, useRef, useState } from "react";
import { findPattern } from "./FindBar";

// Inline emphasis, links and code can split a single phrase across text nodes.
function noteText(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; start: number; end: number }[] = [];
  let text = "";
  let block: Element | null | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement?.closest(
      "p,li,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,.excerpt,.note-results button",
    );
    if (block !== parent) text += "\n";
    block = parent;
    const start = text.length;
    text += node.textContent;
    nodes.push({ node, start, end: text.length });
  }
  return { nodes, text };
}

function findRanges(root: HTMLElement, query: string) {
  const { nodes, text } = noteText(root);
  let index = 0;
  const ranges: Range[] = [];
  for (const match of text.matchAll(findPattern(query))) {
    const end = match.index + match[0].length;
    while (nodes[index].end <= match.index) index++;
    const range = new Range();
    range.setStart(nodes[index].node, match.index - nodes[index].start);
    while (nodes[index].end < end) index++;
    range.setEnd(nodes[index].node, end - nodes[index].start);
    ranges.push(range);
  }
  return ranges;
}

export function useTextHighlights<T>(
  name: "notes-match" | "result-match",
  query: string,
  source: T,
) {
  const content = useRef<HTMLDivElement>(null);
  const [matches, setMatches] = useState<Range[]>([]);
  useLayoutEffect(() => {
    const ranges =
      query && content.current ? findRanges(content.current, query) : [];
    setMatches(ranges);
    if (!ranges.length) return;
    const highlight = new Highlight();
    for (const range of ranges) highlight.add(range);
    CSS.highlights.set(name, highlight);
    return () => {
      CSS.highlights.delete(name);
    };
  }, [query, name, source]);
  return { content, matches };
}
