import { useState } from "react";
import { tagError, tagsFrom } from "./MeetingFields";
import type { Filter, Library } from "./library";

function startOfDay(value: string, offset = 0) {
  const date = new Date(value + "T00:00:00");
  date.setDate(date.getDate() + offset);
  return date;
}
function localDay(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
function unpackRange(filter: Filter) {
  if (filter.range !== "custom" || !filter.startDate || !filter.endDate)
    return filter.range;
  const days =
    (Date.parse(filter.endDate) - Date.parse(filter.startDate)) / 86400000;
  return days === 30 || days === 90 ? String(days) : "custom";
}
function dateFilter(
  range: string,
  start: string,
  end: string,
): Pick<Filter, "range" | "startDate" | "endDate"> {
  if (range === "30" || range === "90") {
    const now = Date.now();
    return {
      range: "custom",
      startDate: new Date(now - Number(range) * 86400000).toISOString(),
      endDate: new Date(now).toISOString(),
    };
  }
  if (range === "custom")
    return {
      range,
      startDate: startOfDay(start).toISOString(),
      endDate: new Date(startOfDay(end, 1).getTime() - 1).toISOString(),
    };
  return {
    range: range === "today" || range === "past_7_days" ? range : "all",
    startDate: undefined,
    endDate: undefined,
  };
}

function DateRange({
  value,
  change,
}: {
  value: Filter;
  change: Library["change"];
}) {
  const [start, setStart] = useState(localDay(value.startDate));
  const [end, setEnd] = useState(localDay(value.endDate));
  const [range, setRange] = useState(unpackRange(value));
  function choose(next: string) {
    setRange(next);
    if (next !== "custom")
      change({ ...value, ...dateFilter(next, start, end) });
  }
  function update(from: string, to: string) {
    setStart(from);
    setEnd(to);
    if (from && to && from <= to)
      change({ ...value, ...dateFilter("custom", from, to) });
  }
  return (
    <>
      <label>
        Date range
        <select
          value={range}
          onChange={(event) => choose(event.currentTarget.value)}
        >
          <option value="all">All time</option>
          <option value="today">Today</option>
          <option value="past_7_days">Past 7 days</option>
          <option value="30">Past 30 days</option>
          <option value="90">Past 90 days</option>
          <option value="custom">Choose dates</option>
        </select>
      </label>
      {range === "custom" ? (
        <>
          <label>
            From
            <input
              type="date"
              value={start}
              max={end}
              onChange={(e) => update(e.currentTarget.value, end)}
            />
          </label>
          <label>
            Through
            <input
              type="date"
              value={end}
              min={start}
              onChange={(e) => update(start, e.currentTarget.value)}
            />
          </label>
          {!start || !end || start > end ? (
            <small role="status">
              Choose both dates in order to filter meetings.
            </small>
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function WorkspaceSelect({
  servers,
  value: scope,
  change,
  label,
}: {
  servers: Library["page"]["servers"];
  value: Filter["scope"];
  change: (value: Filter["scope"]) => void;
  label: string;
}) {
  function choose(value: string) {
    const next: Filter["scope"] =
      value === "all" || value === "personal"
        ? { kind: value }
        : { kind: "guild", serverId: value };
    change(next);
  }
  return (
    <select
      aria-label={label}
      value={scope.kind === "guild" ? scope.serverId : scope.kind}
      onChange={(e) => choose(e.currentTarget.value)}
    >
      <option value="all">All meetings</option>
      <option value="personal">Personal</option>
      {servers.map((s) => (
        <option value={s.id} key={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

function WorkspaceFilter({ library }: { library: Library }) {
  const { filter, change, page } = library;
  const { scope, channelId } = filter;
  const channels = new Map(
    page.meetings
      .filter((row) => !row.personal)
      .map((row) => [row.channelId, row.channelName]),
  );
  return (
    <>
      <label>
        Workspace
        <WorkspaceSelect
          label="Workspace"
          servers={page.servers}
          value={scope}
          change={(scope) => change({ ...filter, scope, channelId: undefined })}
        />
      </label>
      {scope.kind === "guild" ? (
        <label>
          Channel
          <select
            value={channelId ?? ""}
            onChange={(e) =>
              change({
                ...filter,
                channelId: e.currentTarget.value || undefined,
              })
            }
          >
            <option value="">All channels</option>
            {channelId && !channels.has(channelId) ? (
              <option value={channelId}>Selected channel</option>
            ) : null}
            {[...channels].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </>
  );
}

export function Filters({ library }: { library: Library }) {
  const { filter, change } = library;
  const [tag, setTag] = useState(filter.tags?.join(", ") ?? "");
  const issue = tagError(tag, 100);
  function applyTags() {
    if (issue) return;
    const tags = tagsFrom(tag);
    change({ ...filter, tags: tags.length ? tags : undefined });
  }
  return (
    <div className="filters">
      <WorkspaceFilter library={library} />
      <DateRange value={filter} change={change} />
      <label>
        Show
        <select
          value={
            filter.archivedOnly
              ? "archived"
              : filter.includeArchived
                ? "all"
                : "active"
          }
          onChange={(e) => {
            const value = e.currentTarget.value;
            change({
              ...filter,
              archivedOnly: value === "archived",
              includeArchived: value === "all",
            });
          }}
        >
          <option value="active">Active only</option>
          <option value="archived">Archived only</option>
          <option value="all">All meetings</option>
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={filter.attendedOnly}
          onChange={(e) =>
            change({ ...filter, attendedOnly: e.currentTarget.checked })
          }
        />
        Attended
      </label>
      <form
        className="row tag-filter"
        onSubmit={(e) => {
          e.preventDefault();
          applyTags();
        }}
      >
        <label>
          Tags
          <input
            value={tag}
            aria-invalid={Boolean(issue)}
            aria-describedby={issue ? "tag-filter-error" : undefined}
            placeholder="Planning, design"
            onChange={(e) => setTag(e.currentTarget.value)}
          />
        </label>
        <button
          type="submit"
          className="secondary-button"
          disabled={Boolean(issue)}
        >
          Apply tags
        </button>
      </form>
      {issue ? (
        <p id="tag-filter-error" role="alert" className="error">
          {issue}
        </p>
      ) : null}
    </div>
  );
}
