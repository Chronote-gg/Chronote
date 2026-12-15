// Run the same fixture as Jest on the image runner without installing packages.
import { history } from "../fixtures/meetingHistory.ts";
import { verifyCheckpointFinishStorage } from "./containerFixture.ts";

verifyCheckpointFinishStorage(history);
