import { Button } from "@bitrate-labs/design-system/ui/button";
import { Textarea } from "@bitrate-labs/design-system/ui/textarea";
import {
  IconArrowUp,
  IconAt,
  IconCornerDownLeft,
  IconHash,
  IconPlayerStopFilled,
} from "@tabler/icons-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  insertReference,
  referenceRanges,
  referenceText,
  type Reference,
} from "./references";
import { useReferencePicker } from "./useReferencePicker";
import "../home/brand.css";
import classes from "./QuestionComposer.module.css";

type Picker = ReturnType<typeof useReferencePicker>;

export function Working({ children }: { children: ReactNode }) {
  return (
    <div className={classes.working} role="status">
      <span className={classes.meter} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      {children}
    </div>
  );
}

function Options({
  picker,
  busy,
  error,
  above,
}: {
  picker: Picker;
  above: boolean;
  busy?: boolean;
  error?: boolean;
}) {
  const { index, id, matches, highlight, pick, active } = picker;
  if (!active) return null;
  const channels = active.kind === "#";
  const label = channels ? "Channels" : "People";
  return (
    <div
      ref={picker.menu}
      role="listbox"
      data-side={above ? "above" : undefined}
      id={id}
      aria-label={label}
      aria-busy={busy}
      className={classes.options}
      onMouseDown={(e) => e.preventDefault()}
    >
      {!matches.length && (
        <div className={classes.empty} role="status">
          {busy
            ? "Loading…"
            : error
              ? "Suggestions unavailable"
              : "No matching " + label.toLowerCase()}
        </div>
      )}
      {matches.map((item, i) => (
        <div
          role="option"
          key={referenceText(item)}
          id={id + "-" + i}
          aria-selected={i === index}
          data-value={referenceText(item)}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse" && (e.movementX || e.movementY))
              highlight(i);
          }}
          onClick={() => pick(item)}
        >
          {channels ? (
            <IconHash size={18} />
          ) : (
            <span className={classes.avatar} aria-hidden="true">
              {item.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className={classes.name}>{item.name}</span>
          {item.handle && (
            <span className={classes.handle}>@{item.handle}</span>
          )}
          {i === index && <IconCornerDownLeft size={15} aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}

function MarkedText({
  text,
  items,
}: {
  text: string;
  items: readonly Reference[];
}) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const { start, end } of referenceRanges(text, items)) {
    parts.push(
      text.slice(offset, start),
      <mark key={start}>{text.slice(start, end)}</mark>,
    );
    offset = end;
  }
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
}

export type QuestionProps = {
  value: string;
  onChange: (next: string) => void;
  onSend: (text: string) => void;
  references: readonly Reference[];
  scope?: ReactNode;
  initialPicker?: boolean;
  onPick?: (text: string, item: Reference) => void;
  pending?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  loadingReferences?: boolean;
  requestReferences?: () => void;
  referenceError?: boolean;
  mode?: "thread" | "home" | "reply";
  contextAction?: ReactNode;
  sendDisabled?: boolean;
  placeholder?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  children?: ReactNode;
};

export function QuestionComposer(props: QuestionProps) {
  const {
    value,
    onChange,
    onSend,
    references,
    initialPicker,
    onPick,
    pending,
    onStop,
    disabled,
  } = props;
  const inner = useRef<HTMLTextAreaElement>(null);
  const input = props.inputRef ?? inner;
  const mirror = useRef<HTMLDivElement>(null);
  const picker = useReferencePicker({
    input,
    value,
    items: references,
    onChange,
    onPick,
    initialPicker,
  });
  const { active } = picker;
  const thread = props.mode === "thread" || props.mode === "reply";
  const request = props.requestReferences;
  useEffect(() => {
    if (active) request?.();
  }, [Boolean(active), request]);
  function send() {
    if (disabled || pending || props.sendDisabled || !value.trim()) return;
    const chosen = initialPicker ? picker.matches[picker.index] : undefined;
    const question =
      active && chosen
        ? insertReference(value, active, referenceText(chosen), true).text
        : value;
    picker.close();
    onSend(question.trim());
  }
  const editor = (
    <div className={classes.editor}>
      <div className={classes.mirror} ref={mirror} aria-hidden="true">
        <MarkedText text={value.slice(0, active?.start)} items={references} />
        {active && (
          <>
            <span ref={picker.anchor}>
              {value.slice(active.start, active.end)}
            </span>
            {initialPicker && active.end === value.length && <i />}
            <MarkedText text={value.slice(active.end)} items={references} />
          </>
        )}
      </div>
      <Textarea
        {...picker.control}
        className={classes.input}
        rows={2}
        value={value}
        ref={input}
        data-testid="ask-input"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={10000}
        aria-label="Ask about a meeting"
        placeholder={props.placeholder ?? "Ask about a meeting…"}
        readOnly={pending && !initialPicker}
        disabled={disabled}
        onScroll={(event) => {
          if (mirror.current)
            mirror.current.scrollTop = event.currentTarget.scrollTop;
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && pending && !active && onStop) {
            event.preventDefault();
            onStop();
            return;
          }
          if (picker.keyDown(event)) return;
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.repeat &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            send();
          }
        }}
      />
      <Options
        above={thread}
        picker={picker}
        busy={props.loadingReferences}
        error={props.referenceError}
      />
    </div>
  );
  return (
    <div
      className={`${classes.surface} ${thread ? classes.thread : ""} ph-no-capture`}
      data-question-surface=""
    >
      <form
        className={classes.form}
        aria-label="Meeting question"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className={classes.top}>
          {props.scope}
          <div className={classes.tools}>
            {props.contextAction}
            {(["#", "@"] as const).map((kind) => (
              <Button
                key={kind}
                variant="ghost"
                size="icon"
                type="button"
                disabled={disabled || pending}
                aria-pressed={active?.kind === kind}
                aria-label={kind === "#" ? "Pick a channel" : "Pick a person"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => picker.insert(kind)}
              >
                {kind === "#" ? <IconHash size={18} /> : <IconAt size={18} />}
              </Button>
            ))}
          </div>
        </div>
        {editor}
        {pending && onStop ? (
          <Button
            type="button"
            size="icon"
            className={classes.send}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(event) => {
              // Stop can turn this button back into Submit during the same click.
              event.preventDefault();
              onStop();
            }}
            aria-label="Stop"
            data-testid="ask-stop"
          >
            <IconPlayerStopFilled size={15} />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon"
            className={classes.send}
            aria-label="Ask Chronote"
            title="Send (Enter)"
            disabled={
              disabled || pending || props.sendDisabled || !value.trim()
            }
            data-testid="ask-send"
            onMouseDown={(e) => e.preventDefault()}
          >
            <IconArrowUp size={21} />
          </Button>
        )}
      </form>
      {props.children}
    </div>
  );
}
