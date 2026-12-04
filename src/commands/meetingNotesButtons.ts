import {
  handleAutoRecordSetupButton,
  isAutoRecordSetupButton,
} from "./autoRecordSetup";
import {
  handleNotesCorrectionAccept,
  handleNotesCorrectionButton,
  handleNotesCorrectionReject,
  isNotesCorrectionAccept,
  isNotesCorrectionButton,
  isNotesCorrectionReject,
} from "./notesCorrections";

export const meetingNotesButtonHandlers = [
  {
    matches: isNotesCorrectionAccept,
    handle: handleNotesCorrectionAccept,
  },
  {
    matches: isNotesCorrectionReject,
    handle: handleNotesCorrectionReject,
  },
  {
    matches: isNotesCorrectionButton,
    handle: handleNotesCorrectionButton,
  },
  {
    matches: isAutoRecordSetupButton,
    handle: handleAutoRecordSetupButton,
  },
];
