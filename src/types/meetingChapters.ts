export type MeetingChapter = {
  title: string;
  seconds: number;
};

export type MeetingChapters = {
  audioKey: string;
  transcriptKey: string;
  entries: MeetingChapter[];
};
