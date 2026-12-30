import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { AskStartingState, type AskContextMeeting } from "./AskStartingState";
import { AskComposer } from "./AskComposer";
import { Pill, Stack } from "@mantine/core";

const meetings = [
  { id: "1", title: "Product planning", timestamp: "2026-11-16T14:00:00Z" },
  { id: "2", title: "Weekly team catch-up", timestamp: "2026-11-15T14:00:00Z" },
  { id: "3", title: "Launch review", timestamp: "2026-11-14T14:00:00Z" },
];

const meta: Meta<typeof AskStartingState> = {
  title: "Ask/Starting state",
  tags: ["ask-starting"],
  component: AskStartingState,
  args: {
    count: 8,
    meetings,
    loading: false,
    failed: false,
    selectedIds: [],
    onSelect: () => undefined,
    onExample: () => undefined,
    onRetry: () => undefined,
  },
  render: (args) => {
    const [selected, setSelected] = useState<AskContextMeeting[]>([]);
    const [draft, setDraft] = useState("");
    const inputRef = useRef<HTMLTextAreaElement>(null);
    return (
      <Stack maw={760} p="md">
        <AskStartingState
          {...args}
          selectedIds={selected.map((meeting) => meeting.id)}
          onSelect={(meeting) => setSelected([...selected, meeting])}
          onExample={(question) => {
            setDraft(question);
            inputRef.current?.focus();
          }}
        />
        <AskComposer
          listMode="mine"
          isArchived={false}
          askAccessAllowed
          selectedGuildId="guild"
          draft={draft}
          onDraftChange={setDraft}
          onAsk={() => undefined}
          askPending={false}
          errorMessage={null}
          inputRef={inputRef}
          contextChips={
            <Pill.Group>
              {selected.map((meeting) => (
                <Pill
                  key={meeting.id}
                  withRemoveButton
                  onRemove={() =>
                    setSelected(
                      selected.filter((item) => item.id !== meeting.id),
                    )
                  }
                >
                  {meeting.title}
                </Pill>
              ))}
            </Pill.Group>
          }
        />
      </Stack>
    );
  },
};
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Empty: Story = { args: { count: 0, meetings: [] } };
export const Loading: Story = {
  args: { count: undefined, loading: true, meetings: [] },
};
export const Failed: Story = {
  args: { count: undefined, failed: true, meetings: [] },
};
export const NotesPending: Story = { args: { count: 2, meetings: [] } };
export const Mobile: Story = {};

export const AtLimit: Story = {
  args: {
    meetings: [
      ...meetings,
      { id: "4", title: "Design review", timestamp: "2026-11-13T14:00:00Z" },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rows = canvas.getAllByRole("button", { name: /, Add to context$/ });
    for (const row of rows.slice(0, 3)) await userEvent.click(row);
    await userEvent.tab();
    await expect(rows[3]).toHaveFocus();
    await expect(rows[3]).toHaveAccessibleName(
      "Design review, Remove a meeting to add another",
    );
    await expect(rows[3]).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Enter} ");
    await expect(
      canvas.getAllByRole("button", { name: /, Added$/ }),
    ).toHaveLength(3);
  },
};

export const SearchPending: Story = {
  args: {
    searchQuery: "planning",
    onSearchChange: () => undefined,
    coverage: "partial",
    count: undefined,
  },
};
