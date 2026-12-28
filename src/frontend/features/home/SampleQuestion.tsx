import { Button } from "@bitrate-labs/design-system/ui/button";
import {
  IconChevronLeft,
  IconChevronRight,
  IconFileText,
  IconWaveSine,
} from "@tabler/icons-react";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { QuestionComposer, Working } from "../ask/QuestionComposer";
import {
  campaign,
  sampleExcerpt,
  sampleReferences,
  starter,
} from "./sampleMeetings";
import { SampleTranscript, SourceIcon } from "./SampleNotes";
import styles from "./Landing.module.css";

function Excerpt({ question }: { question: string }) {
  const [expanded, toggle] = useState(false);
  const excerpt = sampleExcerpt(question);
  if (!excerpt)
    return (
      <p className={styles.noMatch}>No match in these example meetings.</p>
    );
  const {
    meeting,
    line: [time, speaker, text],
  } = excerpt;
  return (
    <section aria-label="Meeting excerpt" className={styles.excerpt}>
      <div className={styles.caption}>
        <IconFileText size={17} />
        <strong>{meeting.title}</strong> · #{meeting.channel}
      </div>
      {expanded ? (
        <SampleTranscript meeting={meeting} selected={time} />
      ) : (
        <blockquote>
          <strong>{speaker}</strong>
          <q>{text}</q>
        </blockquote>
      )}
      <Button
        variant="link"
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        {expanded ? (
          <>
            <IconChevronLeft size={17} />
            Back to quote
          </>
        ) : (
          <>
            <IconWaveSine size={18} />
            Transcript <span>{time}</span>
            <IconChevronRight size={16} />
          </>
        )}
      </Button>
    </section>
  );
}

type Reply = { question: string; loading: boolean };
function SampleReply({ reply }: { reply: Reply | null }) {
  const inner = useRef<HTMLDivElement>(null);
  const outer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = inner.current,
      box = outer.current;
    if (!content || !box) return;
    const measure = new ResizeObserver(([entry]) => {
      box.style.height = entry.borderBoxSize[0].blockSize + "px";
    });
    measure.observe(content);
    return () => measure.disconnect();
  }, []);
  function reveal() {
    const bounds = outer.current?.parentElement?.getBoundingClientRect();
    if (!reply || !bounds || bounds.top >= innerHeight) return;
    const delta = Math.min(bounds.bottom - innerHeight + 16, bounds.top - 12);
    if (delta > 0) window.scrollBy({ top: delta, behavior: "instant" });
  }
  return (
    <div
      ref={outer}
      aria-live="polite"
      className={styles.reply}
      data-ready={reply && !reply.loading ? "true" : undefined}
      onTransitionEnd={(event) => {
        if (event.target === outer.current) reveal();
      }}
    >
      <div ref={inner}>
        {reply && (
          <div className={styles.answer}>
            {reply.loading ? (
              <Working>Checking notes</Working>
            ) : (
              <Excerpt question={reply.question} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function SampleQuestion() {
  const [text, setText] = useState(starter);
  const [reply, setReply] = useState<Reply | null>(null);
  useEffect(() => {
    if (!reply?.loading) return;
    const timer = setTimeout(
      () => setReply({ ...reply, loading: false }),
      1320,
    );
    return () => clearTimeout(timer);
  }, [reply]);
  function update(value: string) {
    setText(value);
    setReply(null);
  }
  function ask(value: string) {
    const question = value.trim();
    setText(question);
    setReply({ question, loading: true });
  }
  return (
    <QuestionComposer
      value={text}
      onChange={update}
      onSend={ask}
      references={sampleReferences}
      scope={
        <>
          <SourceIcon source={campaign.source} />
          {campaign.source}
        </>
      }
      initialPicker
      pending={reply?.loading}
      onStop={() => setReply(null)}
      onPick={(draft, item) => {
        if (
          item.kind === "#" &&
          /^What did @[\w.]+ say in #[\w-]+\??\s*$/.test(draft)
        )
          ask(draft.trim().replace(/\??$/, "?"));
      }}
    >
      <SampleReply reply={reply} />
    </QuestionComposer>
  );
}
