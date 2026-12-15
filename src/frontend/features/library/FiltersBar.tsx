import {
  Box,
  Button,
  Group,
  Stack,
  SimpleGrid,
  TextInput,
  MultiSelect,
} from "@mantine/core";
import { useState } from "react";
import { IconSearch } from "@tabler/icons-react";
import Surface from "../../components/Surface";
import FormSelect from "../../components/FormSelect";
import classes from "./FiltersBar.module.css";

type FiltersBarProps = {
  query: string;
  onQueryChange: (value: string) => void;
  tagOptions: string[];
  selectedTags: string[];
  onTagsChange: (tags: string[]) => void;
  selectedRange: string;
  onRangeChange: (value: string) => void;
  archiveFilter: "active" | "archived" | "all";
  onArchiveFilterChange: (value: "active" | "archived" | "all") => void;
  selectedChannel: string | null;
  onChannelChange: (value: string | null) => void;
  channelOptions: { value: string; label: string }[];
};

export function FiltersBar({
  query,
  onQueryChange,
  tagOptions,
  selectedTags,
  onTagsChange,
  selectedRange,
  onRangeChange,
  archiveFilter,
  onArchiveFilterChange,
  selectedChannel,
  onChannelChange,
  channelOptions,
}: FiltersBarProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters =
    selectedTags.length +
    Number(archiveFilter !== "active") +
    Number(selectedRange !== "all") +
    Number(Boolean(selectedChannel));
  return (
    <Surface p={{ base: "xs", sm: "md" }} tone="soft">
      <Stack gap="sm">
        <Group gap="xs" align="center">
          <TextInput
            classNames={{
              root: classes.search,
              label: classes.label,
              input: classes.field,
            }}
            label="Search loaded meetings"
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder="Search loaded meetings"
            aria-label="Search loaded meetings"
            leftSection={<IconSearch size={16} />}
            data-testid="library-search"
          />
          <Button
            hiddenFrom="sm"
            variant="subtle"
            onClick={() => setFiltersOpen((open) => !open)}
            aria-expanded={filtersOpen}
            aria-controls="meeting-secondary-filters"
          >
            {activeFilters ? `Filters (${activeFilters})` : "Filters"}
          </Button>
        </Group>
        <Box
          id="meeting-secondary-filters"
          display={{ base: filtersOpen ? "block" : "none", sm: "block" }}
        >
          <SimpleGrid
            type="container"
            cols={{ base: 1, "22rem": 2, "42rem": 4 }}
            spacing="md"
          >
            <MultiSelect
              aria-label="Tags"
              data={tagOptions}
              placeholder="Tags"
              value={selectedTags}
              onChange={onTagsChange}
              searchable
              clearable
            />
            <FormSelect
              aria-label="Archive status"
              value={archiveFilter}
              onChange={(value) =>
                onArchiveFilterChange(
                  value === "archived" || value === "all" ? value : "active",
                )
              }
              data-testid="library-archive-filter"
              data={[
                { value: "active", label: "Active" },
                { value: "archived", label: "Archived" },
                { value: "all", label: "All" },
              ]}
            />
            <FormSelect
              aria-label="Date range"
              value={selectedRange}
              onChange={(value) => onRangeChange(value || "30")}
              data-testid="library-range"
              data={[
                { value: "7", label: "Last 7 days" },
                { value: "30", label: "Last 30 days" },
                { value: "90", label: "Last 90 days" },
                { value: "today", label: "Today" },
                { value: "custom", label: "Custom dates" },
                { value: "all", label: "All time" },
              ]}
            />
            <FormSelect
              aria-label="Channel"
              placeholder="Channel"
              value={selectedChannel}
              onChange={onChannelChange}
              data-testid="library-channel"
              data={channelOptions}
              clearable
            />
          </SimpleGrid>
        </Box>
      </Stack>
    </Surface>
  );
}
