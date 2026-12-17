// Run the same fixture as Jest on the image runner without installing packages.
// Keep both imports compatible with Node's built-in TypeScript stripping.
import { history } from "../fixtures/meetingHistory.ts";
import { verifyCheckpointFinishStorage } from "./containerFixture.ts";

verifyCheckpointFinishStorage(history);
