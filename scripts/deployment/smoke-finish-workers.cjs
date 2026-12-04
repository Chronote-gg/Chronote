const assert = require("node:assert/strict");
const fs = require("node:fs");

async function main() {
  assert.equal(
    process.env.MOCK_MODE,
    "true",
    "Use the offline mock environment",
  );
  assert.equal(process.env.USE_LOCAL_DYNAMODB, "true");
  assert.deepEqual(JSON.parse(process.env.FINISH_SECRET_ARNS ?? "{}"), {});
  fs.accessSync("/opt/lambda/node_modules/aws-lambda-ric/index.mjs");
  const { audio, notes } = require("../../dist/apps/finishWorkers/main");
  const deadline = { getRemainingTimeInMillis: () => 20000 };
  await audio({ Records: [] }, deadline);
  await notes(
    {
      guildId: "synthetic",
      channelId_timestamp: "synthetic#fixture",
      meetingId: "synthetic",
    },
    deadline,
  );
  console.log(
    "Both finish-worker handlers loaded and processed synthetic events",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
