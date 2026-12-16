import { uiControls } from "../../../uiTokens";
import { useRef, type ReactNode } from "react";
import { Box, Button, Group, Stack } from "@mantine/core";

type MobileMeetingSectionsProps = {
  notes: ReactNode;
  audio: ReactNode;
  transcript: ReactNode;
  attendees: ReactNode;
};

export function MobileMeetingSections({
  notes,
  audio,
  transcript,
  attendees,
}: MobileMeetingSectionsProps) {
  const notesPanel = useRef<HTMLDivElement>(null);
  const audioPanel = useRef<HTMLDivElement>(null);
  const transcriptPanel = useRef<HTMLDivElement>(null);
  const panels = [
    { label: "Notes", content: notes, ref: notesPanel },
    { label: "Audio", content: audio, ref: audioPanel },
    { label: "Transcript", content: transcript, ref: transcriptPanel },
  ];

  return (
    <Stack gap="md">
      <Group gap="xs" aria-label="Jump to meeting section" role="navigation">
        {panels.map(({ label, ref }) => (
          <Button
            key={label}
            variant="default"
            size="xs"
            mih={uiControls.touch}
            onClick={() => {
              ref.current?.focus({ preventScroll: true });
              ref.current?.scrollIntoView({ block: "start" });
            }}
          >
            {label}
          </Button>
        ))}
      </Group>
      {panels.map(({ label, content, ref }) => (
        <Box
          key={label}
          ref={ref}
          tabIndex={-1}
          aria-label={`Meeting ${label.toLowerCase()}`}
          role="region"
        >
          {content}
        </Box>
      ))}
      {attendees}
    </Stack>
  );
}
