/** @jest-environment node */
import { randomUUID } from "node:crypto";
import {
  FINISH_GUILD_ID,
  FINISH_START,
  finishRow,
  spokenInput,
  startFinishWorker,
  type FinishWorker,
} from "./harness/finisher";
import { useFinishWorld } from "./harness/finishScenario";
import type { World } from "./harness/world";

let world: World;
useFinishWorld((created) => {
  world = created;
});

const origin = Date.parse(FINISH_START);
const topic = "community gardens";

async function startFresh() {
  const epoch = randomUUID();
  await world.rows.put("ConfigOverridesTable", {
    scopeId: `server#${FINISH_GUILD_ID}`,
    configKey: "context.meetingMemory",
    value: { epoch, enabled: true, since: origin - 1 },
    updatedAt: FINISH_START,
    updatedBy: "manager",
  });
  return epoch;
}

async function finish(worker: FinishWorker, sequence: number) {
  const row = finishRow("garden-" + sequence, {
    timestamp: new Date(origin + sequence * 1000).toISOString(),
  });
  await world.rows.seedHistory(row);
  const claim = await worker.claim(row);
  if (!claim) throw new Error("Expected the worker to claim the new meeting");
  const first = sequence === 1;
  const speech = first
    ? "We plan to plant community gardens."
    : "It is planting season.";
  world.openai.script(
    "text",
    speech,
    JSON.stringify({
      summaryLabel: "Planning",
      summarySentence: speech,
      memoryTopic: first ? topic : null,
    }),
  );
  const before = world.openai.calls.length;
  await worker.run(() =>
    worker.finish.finishMeeting(claim, async () =>
      spokenInput(claim.history, speech),
    ),
  );
  const calls = world.openai.calls.slice(before);
  const stored = (await world.rows.history(FINISH_GUILD_ID)).find(
    (item) => item.meetingId === row.meetingId,
  );
  expect(stored).toMatchObject({
    status: "complete",
    delivery: { notes: { outcome: "complete" } },
  });
  expect(calls).toHaveLength(2);
  return {
    stored,
    notesPrompt: JSON.stringify(calls[0].request),
    summaryPrompt: JSON.stringify(calls[1].request),
  };
}

test("a delivered topic reaches only the next notes prompt and clearing it retires the reference", async () => {
  const epoch = await startFresh();
  const worker = await startFinishWorker(world, "garden-worker");
  const source = await finish(worker, 1);
  expect(source.stored?.memoryTopic).toMatchObject({
    epoch,
    length: topic.length,
  });
  expect(source.notesPrompt).not.toContain("pastTopics");
  expect(source.summaryPrompt).toContain("memoryTopic");
  const next = await finish(worker, 2);
  expect(next.notesPrompt).toContain("pastTopics");
  expect(next.notesPrompt).toContain(topic);
  expect(next.notesPrompt).not.toContain("We plan to plant");
  expect(next.summaryPrompt).not.toContain("pastTopics");
  expect(next.stored?.memoryTopic).toBeUndefined();
  await startFresh();
  const cleared = await finish(worker, 3);
  expect(cleared.notesPrompt).not.toContain("pastTopics");
  expect(cleared.notesPrompt).not.toContain(topic);
  expect(cleared.summaryPrompt).toContain("memoryTopic");
});
