import { history } from "../fixtures/meetingHistory";
import { verifyCheckpointFinishStorage } from "./containerFixture";

test("compiled finish persists real storage retries and retains exhausted audio", () => {
  verifyCheckpointFinishStorage(history);
});
