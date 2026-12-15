import { useLayoutEffect, useRef, useState } from "react";
import { IconThumbDown, IconThumbUp } from "@tabler/icons-react";
import { actionError, declined } from "./actions";

type Rating = "up" | "down";
type Props = {
  disabled: boolean;
  refresh: () => void;
  save: (rating: Rating, comment?: string) => Promise<unknown>;
};
const choices = [
  { rating: "up", name: "Mark answer helpful", Icon: IconThumbUp },
  { rating: "down", name: "Mark answer needs work", Icon: IconThumbDown },
] as const;

export function AnswerFeedback({ save, disabled, refresh }: Props) {
  const [rating, rate] = useState<Rating>();
  const [saved, setSaved] = useState<Rating>();
  const [comment, edit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const details = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!rating) {
      trigger.current?.focus({ preventScroll: true });
      return;
    }
    details.current?.querySelector("textarea")?.focus({ preventScroll: true });
    details.current?.scrollIntoView({ block: "nearest" });
  }, [rating, error]);
  function close() {
    setError("");
    rate(undefined);
    edit("");
  }
  async function submit() {
    if (!rating || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await save(rating, comment.trim() || undefined);
      setSaved(rating);
      close();
    } catch (reason) {
      if (declined(reason)) return refresh();
      setError(
        actionError(
          reason,
          "Couldn’t confirm the rating. Your feedback may already be saved.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div
        className="row rating-tools"
        role="group"
        aria-label="Rate this answer"
      >
        {choices.map(({ rating: value, name, Icon }) => (
          <button
            className="icon"
            key={value}
            title={name}
            aria-label={name}
            aria-pressed={(rating ?? saved) === value}
            disabled={busy || disabled}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              if (rating === value) close();
              else {
                rate(value);
                setError("");
              }
            }}
          >
            <Icon aria-hidden />
          </button>
        ))}
        {saved && !rating ? <span role="status">Feedback saved.</span> : null}
      </div>
      {rating ? (
        <div ref={details} className="answer-feedback">
          <label>
            {rating === "up" ? "What helped?" : "What could be better?"}{" "}
            (optional)
            <textarea
              rows={2}
              maxLength={1000}
              disabled={busy || disabled}
              value={comment}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.stopPropagation();
                  event.preventDefault();
                  close();
                }
              }}
              onChange={(e) => edit(e.currentTarget.value)}
            />
          </label>
          <p>
            Chronote links feedback to your account and this answer. Leave out
            sensitive details.
          </p>
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="row wrap">
            <button className="quiet" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className="primary push"
              disabled={disabled || busy}
              onClick={() => void submit()}
            >
              {busy ? "Sending…" : "Send feedback"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
