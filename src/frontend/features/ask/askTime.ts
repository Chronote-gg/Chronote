import { format } from "date-fns";

export const formatTime = (value: string) => format(new Date(value), "HH:mm");
export const formatUpdated = (value: string) =>
  format(new Date(value), "MMM d");
