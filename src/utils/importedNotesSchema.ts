import { z } from "zod";
import {
  IMPORT_NOTES_SOURCE_NAME_LIMIT,
  IMPORT_NOTES_SOURCE_URL_LIMIT,
  isHttpSourceUrl,
} from "./importedNotes";

const importNotesSourceUrlSchema = z
  .string()
  .max(IMPORT_NOTES_SOURCE_URL_LIMIT)
  .url()
  .refine(isHttpSourceUrl, {
    message: "Source URL must start with http:// or https://",
  });

export const importNotesSourceFields = {
  sourceName: z.string().max(IMPORT_NOTES_SOURCE_NAME_LIMIT).optional(),
  sourceUrl: importNotesSourceUrlSchema.optional(),
};
