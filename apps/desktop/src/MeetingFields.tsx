import { normalizeTags, parseTags } from "../../../src/utils/tags";

export type MeetingFieldsProps = {
  title: string;
  tags: string;
  onTitleChange: (value: string) => void;
  onTagsChange: (value: string) => void;
};

export function tagsFrom(text: string) {
  return normalizeTags(parseTags(text)) ?? [];
}

export function fieldError(title: string, text: string) {
  if (title.trim().length > 100)
    return "Shorten the title to 100 characters or fewer.";
  return tagError(text);
}

export function tagError(text: string, limit = 50) {
  const tags = tagsFrom(text);
  if (tags.length > 20) return "Use up to 20 tags.";
  if (tags.some((tag) => tag.length > limit))
    return `Shorten each tag to ${limit} characters or fewer.`;
  return "";
}

export function MeetingFields({
  title,
  tags,
  onTitleChange,
  onTagsChange,
  disabled,
}: MeetingFieldsProps & { disabled: boolean }) {
  const message = fieldError(title, tags);
  return (
    <>
      <div className="details-grid">
        <label>
          Title
          <input
            value={title}
            onChange={(event) => onTitleChange(event.currentTarget.value)}
            placeholder="Give your meeting a name"
            disabled={disabled}
          />
        </label>
        <label>
          Tags
          <input
            value={tags}
            onChange={(event) => onTagsChange(event.currentTarget.value)}
            placeholder="planning, research"
            disabled={disabled}
          />
        </label>
      </div>
      {message ? (
        <p className="error" role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}
