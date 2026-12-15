import { useEffect, useRef, useState, type RefObject } from "react";
import {
  IconChevronDown,
  IconChevronUp,
  IconSearch,
  IconX,
} from "@tabler/icons-react";

type FindTarget = "transcript" | "notes";

export function findPattern(query: string) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(" + escaped + ")", "ig");
}

function findTarget(): FindTarget {
  if (document.activeElement?.closest(".notes-pane")) return "notes";
  return document.querySelector(".transcript")?.getClientRects().length
    ? "transcript"
    : "notes";
}

export function useFindField(target: FindTarget, initial = "") {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(Boolean(initial));
  const [text, setText] = useState(initial);
  const [position, setPosition] = useState(0);
  useEffect(() => {
    const key = (ev: KeyboardEvent) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.key.toLowerCase() !== "f") return;
      if (document.querySelector("dialog[open]") || findTarget() !== target)
        return;
      ev.preventDefault();
      setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [target]);
  function change(value: string) {
    setText(value);
    setPosition(0);
  }
  function close() {
    change("");
    setOpen(false);
  }
  function results<T>(matches: T[]) {
    const count = matches.length;
    const index = count ? position % count : 0;
    const move = (step: number) => {
      if (count) setPosition((index + step + count) % count);
    };
    return {
      match: matches[index],
      bar: {
        target,
        input,
        value: text,
        position: index,
        count,
        change,
        move,
        close,
      },
    };
  }
  return {
    open,
    show: () => setOpen(true),
    close,
    query: text.trim(),
    results,
  };
}

export function FindBar({
  target,
  input,
  value,
  count,
  position,
  change,
  move,
  close,
}: {
  target: FindTarget;
  input: RefObject<HTMLInputElement | null>;
  value: string;
  count: number;
  position: number;
  change: (text: string) => void;
  move: (step: number) => void;
  close: () => void;
}) {
  return (
    <div className="find-bar">
      <IconSearch size={17} />
      <input
        autoFocus
        ref={input}
        autoComplete="off"
        spellCheck={false}
        aria-label={"Find in " + target}
        placeholder={
          target === "notes" ? "Find in notes" : "Find words or speakers"
        }
        value={value}
        onChange={(event) => change(event.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") close();
          if (e.key === "Enter") move(e.shiftKey ? -1 : 1);
        }}
      />
      {value.trim() ? (
        <small role="status">
          {count ? position + 1 + " of " + count : "No matches"}
        </small>
      ) : null}
      <button
        className="icon"
        title="Previous match"
        aria-label="Previous match"
        disabled={!count}
        onClick={() => move(-1)}
      >
        <IconChevronUp />
      </button>
      <button
        className="icon"
        title="Next match"
        aria-label="Next match"
        disabled={!count}
        onClick={() => move(1)}
      >
        <IconChevronDown />
      </button>
      <button
        className="icon"
        title="Close search"
        aria-label="Close search"
        onClick={close}
      >
        <IconX />
      </button>
    </div>
  );
}
