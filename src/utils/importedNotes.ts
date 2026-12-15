export const NOTES_EDITOR_MARKDOWN_BYTE_LIMIT = 30_000;
export const IMPORT_NOTES_SOURCE_NAME_LIMIT = 100;
export const IMPORT_NOTES_SOURCE_URL_LIMIT = 2048;

export type ImportNotesMode = "replace" | "append";

export type ImportedNotesSource = {
  sourceName?: string;
  sourceUrl?: string;
};

export const isHttpSourceUrl = (value: string): boolean => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

export const normalizeImportedNotesSource = ({
  sourceName,
  sourceUrl,
}: ImportedNotesSource) => ({
  sourceName: sourceName?.trim() || undefined,
  sourceUrl: sourceUrl?.trim() || undefined,
});

const IMPORTED_NOTES_HEADING = "## Imported notes";

export const normalizeImportedNotes = (notes: string) =>
  notes.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();

const normalizeExistingNotesLineEndings = (notes: string) =>
  notes.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

const resolveSourceLine = (source?: ImportedNotesSource) => {
  const sourceName = source?.sourceName?.trim();
  const sourceUrl = source?.sourceUrl?.trim();
  if (sourceName && sourceUrl) {
    return `Source: ${sourceName} - ${sourceUrl}`;
  }
  if (sourceName) {
    return `Source: ${sourceName}`;
  }
  if (sourceUrl) {
    return `Source: ${sourceUrl}`;
  }
  return "";
};

const buildImportedSection = (
  importedNotes: string,
  source?: ImportedNotesSource,
) => {
  const sourceLine = resolveSourceLine(source);
  if (!sourceLine) {
    return `${IMPORTED_NOTES_HEADING}\n\n${importedNotes}`;
  }
  return `${IMPORTED_NOTES_HEADING}\n\n${sourceLine}\n\n${importedNotes}`;
};

export function importedNotesPrefix(currentNotes?: string | null) {
  const current = normalizeExistingNotesLineEndings(currentNotes ?? "");
  if (!current.trim()) return "";
  return current + (current.endsWith("\n") ? "\n" : "\n\n");
}

export const buildImportedMeetingNotes = (params: {
  currentNotes?: string | null;
  importedNotes: string;
  mode: ImportNotesMode;
  source?: ImportedNotesSource;
}) => {
  const importedNotes = normalizeImportedNotes(params.importedNotes);
  if (params.mode === "replace") {
    return importedNotes;
  }

  return (
    importedNotesPrefix(params.currentNotes) +
    buildImportedSection(importedNotes, params.source)
  );
};
