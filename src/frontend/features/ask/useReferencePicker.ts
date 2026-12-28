import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import {
  insertReference,
  referenceAt,
  referenceText,
  suggestions,
  type Reference,
  type ReferenceKind,
} from "./references";

type PickerInput = {
  input: RefObject<HTMLTextAreaElement | null>;
  value: string;
  items: readonly Reference[];
  onChange: (value: string) => void;
  onPick?: (value: string, item: Reference) => void;
  initialPicker?: boolean;
};

function usePickerPosition(
  input: PickerInput["input"],
  open: boolean,
  index: number,
  value: string,
  position: number | null,
) {
  const menu = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const field = input.current,
      popup = menu.current,
      mark = anchor.current;
    if (!field || !popup || !mark || !open) return;
    const view = window.visualViewport;
    function place() {
      if (!field || !popup || !mark) return;
      const box = field.getBoundingClientRect();
      const point = mark.getClientRects()[0];
      if (!point) return;
      popup.style.left =
        Math.round(
          Math.min(
            Math.max(0, point.left - box.left - 26),
            Math.max(0, box.width - popup.offsetWidth - 50),
          ),
        ) + "px";
      const edge =
        (view?.offsetTop ?? 0) + (view?.height ?? window.innerHeight);
      const above =
        popup.dataset.side === "above" ||
        (document.activeElement === field &&
          point.bottom + popup.offsetHeight + 14 > edge &&
          point.top - popup.offsetHeight > 12);
      const y = above
        ? point.top - box.top - popup.offsetHeight - 8
        : Math.min(box.height, Math.max(0, point.bottom - box.top)) + 8;
      popup.style.top = Math.round(y) + "px";
    }
    function fit() {
      place();
      if (!field || !popup || !view || document.activeElement !== field) return;
      const extra =
        popup.getBoundingClientRect().bottom -
        view.offsetTop -
        view.height +
        12;
      const room = field.getBoundingClientRect().top - view.offsetTop - 12;
      if (extra > 0 && room > 0)
        window.scrollBy({ top: Math.min(extra, room), behavior: "instant" });
    }
    place();
    const observer = new ResizeObserver(fit);
    observer.observe(field);
    observer.observe(popup);
    field.addEventListener("scroll", place);
    view?.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      field.removeEventListener("scroll", place);
      view?.removeEventListener("resize", fit);
    };
  }, [input, open, value, position]);
  useLayoutEffect(() => {
    const el = menu.current;
    const selected = el?.querySelector('[aria-selected="true"]');
    if (!el || !selected) return;
    const row = selected.getBoundingClientRect(),
      box = el.getBoundingClientRect();
    if (row.top < box.top) el.scrollTop -= box.top - row.top + 5;
    if (row.bottom > box.bottom) el.scrollTop += row.bottom - box.bottom + 5;
  }, [index, open, value]);
  return { menu, anchor };
}

function hasModifier(event: KeyboardEvent | globalThis.KeyboardEvent) {
  return event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;
}

function usePreviewKeys(
  input: PickerInput["input"],
  enabled: boolean,
  close: () => void,
  move: (key: string) => void,
) {
  useEffect(() => {
    if (!enabled) return;
    function away(event: MouseEvent) {
      const el = event.target;
      if (
        el instanceof Element &&
        !input.current?.form?.contains(el) &&
        !el.closest("[data-view-notes]")
      )
        close();
    }
    function key(event: globalThis.KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.target !== document.body ||
        event.isComposing ||
        hasModifier(event)
      )
        return;
      if (event.key === "Escape") close();
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      input.current?.focus({ preventScroll: true });
      move(event.key);
    }
    document.addEventListener("click", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("click", away);
      document.removeEventListener("keydown", key);
    };
  }, [enabled, input, close, move]);
}

export function useReferencePicker({
  input,
  value,
  items,
  onChange,
  onPick,
  initialPicker = false,
}: PickerInput) {
  const id = useId();
  const [point, setPoint] = useState(initialPicker ? value.length : null);
  const [activeIndex, setActiveIndex] = useState(0);
  const composing = useRef(false);
  const restore = useRef<number | null>(value.length || null);
  const dismissed = useRef<number | null>(null);
  const fragment = referenceAt(value, point);
  const matches = suggestions(items, fragment);
  const active =
    fragment?.query.includes(" ") && !matches.length ? null : fragment;
  const open = Boolean(active);
  const index = activeIndex < matches.length ? activeIndex : 0;
  const { menu, anchor } = usePickerPosition(input, open, index, value, point);

  function track(pos: number | null) {
    if (pos !== point) setActiveIndex(0);
    setPoint(pos);
  }
  function close() {
    dismissed.current = point;
    track(null);
  }
  function move(key: string) {
    const count = matches.length;
    if (count)
      setActiveIndex(
        (i) =>
          ((i < count ? i : 0) + (key === "ArrowDown" ? 1 : -1) + count) %
          count,
      );
  }
  usePreviewKeys(input, initialPicker && open, close, move);
  useLayoutEffect(() => {
    const field = input.current;
    if (field && restore.current !== null) {
      const caret = restore.current;
      restore.current = null;
      field.setSelectionRange(caret, caret);
    }
  });
  function inspect(event: SyntheticEvent<HTMLTextAreaElement>) {
    const el = event.currentTarget;
    if (composing.current || el.readOnly || el !== document.activeElement)
      return;
    if (
      event.type === "select" &&
      el.selectionStart === dismissed.current &&
      el.selectionStart === el.selectionEnd
    )
      return;
    dismissed.current = null;
    track(el.selectionStart === el.selectionEnd ? el.selectionStart : null);
  }
  function edit(event: SyntheticEvent<HTMLTextAreaElement>) {
    const el = event.currentTarget;
    dismissed.current = null;
    onChange(el.value);
    setActiveIndex(0);
    setPoint(composing.current ? null : el.selectionStart);
  }
  function replace(
    range: { start: number; end: number },
    text: string,
    item?: Reference,
  ) {
    const el = input.current;
    if (!el) return;
    const next = insertReference(value, range, text, Boolean(item));
    el.focus({ preventScroll: true });
    const remaining =
      initialPicker && item?.kind === "@"
        ? referenceAt(next.text, next.text.length)
        : null;
    const completeChannel =
      remaining?.kind === "#" &&
      !items.some((option) => referenceText(option) === "#" + remaining.query);
    restore.current = completeChannel ? next.text.length : next.caret;
    dismissed.current = item && !completeChannel ? next.caret : null;
    onChange(next.text);
    track(completeChannel ? next.text.length : item ? null : next.caret);
    setActiveIndex(0);
    if (item) onPick?.(next.text, item);
  }
  function pick(item: Reference) {
    if (active) replace(active, referenceText(item), item);
  }
  function insert(kind: ReferenceKind) {
    const el = input.current;
    if (!el) return;
    const existing =
      initialPicker &&
      value.match(kind === "#" ? /#(?:[\w-]+)?/ : /@(?:[\w.]+)?/);
    if (existing && existing.index !== undefined) {
      replace(
        { start: existing.index, end: existing.index + existing[0].length },
        kind,
      );
      return;
    }
    replace(active ?? { start: el.selectionStart, end: el.selectionEnd }, kind);
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      composing.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return true;
    if (!open) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return true;
    }
    if (hasModifier(event)) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      move(event.key);
      return true;
    }
    if (event.key !== "Enter" && !(event.key === "Tab" && matches.length))
      return false;
    event.preventDefault();
    if (!event.repeat) {
      if (matches[index]) pick(matches[index]);
      else close();
    }
    return true;
  }
  const control = {
    "aria-haspopup": "listbox" as const,
    "aria-autocomplete": "list" as const,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant":
      open && matches.length ? id + "-" + index : undefined,
    onChange: edit,
    onFocus: inspect,
    onSelect: inspect,
    onClick: inspect,
    onBlur: (e: React.FocusEvent<HTMLTextAreaElement>) => {
      if (
        initialPicker &&
        (e.relatedTarget?.id === "discord-notes" ||
          e.relatedTarget?.closest("#discord-notes"))
      )
        return;
      close();
    },
    onCompositionStart: () => {
      composing.current = true;
      close();
    },
    onCompositionEnd: (e: SyntheticEvent<HTMLTextAreaElement>) => {
      composing.current = false;
      inspect(e);
    },
  };
  return {
    id,
    control,
    active,
    menu,
    anchor,
    matches,
    index,
    pick,
    insert,
    keyDown,
    close,
    highlight: setActiveIndex,
  };
}
