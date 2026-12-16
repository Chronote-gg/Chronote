/** @jest-environment node */
import { writerDeploymentFixture } from "../fixtures/offerWriter";
import { verifyLedgerWriterDeployment } from "../../src/services/ledgerWriterDeployment";
const clusterArn = "arn:aws:ecs:us-east-1:123456789012:cluster/test";
const serviceArn = "arn:aws:ecs:us-east-1:123456789012:service/test/api";
const taskDefinitionArn =
  "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2";
const imageDigest = "sha256:" + "a".repeat(64);
const taskArn = "arn:aws:ecs:us-east-1:123456789012:task/test/task-one";
const target = { clusterArn, serviceArn, containerName: "api", imageDigest };
function fixture() {
  return writerDeploymentFixture({
    ...target,
    taskDefinitionArn,
    taskArns: [taskArn],
  });
}

afterEach(() => jest.restoreAllMocks());
test("verifies every API writer and the sample writer task at the expected immutable image", async () => {
  const f = fixture();
  expect(
    await verifyLedgerWriterDeployment(f.ecs, target, { taskArn, imageDigest }),
  ).toMatchObject({
    clusterArn,
    serviceArn,
    taskDefinitionArn,
    imageDigest,
    taskArns: [taskArn],
  });
});
test("sample task must belong to the selected writer service", async () => {
  const f = fixture();
  await expect(
    verifyLedgerWriterDeployment(f.ecs, target, {
      taskArn: "arn:aws:ecs:us-east-1:123456789012:task/test/foreign-task",
      imageDigest,
    }),
  ).rejects.toThrow();
});
test("rollout or pending tasks prevent a deployment boundary", async () => {
  const f = fixture();
  f.send.mockReset().mockResolvedValueOnce({
    services: [{ ...f.service, pendingCount: 1 }],
  } as never);
  await expect(
    verifyLedgerWriterDeployment(f.ecs, target, { taskArn, imageDigest }),
  ).rejects.toThrow();
});
test("a different deployed image cannot satisfy expected ledger writer proof", async () => {
  const f = fixture();
  f.send.mockReset();
  f.mockTaskListing().mockResolvedValueOnce({
    tasks: [
      {
        ...f.tasks[0],
        containers: [
          {
            name: "api",
            imageDigest: "sha256:" + "b".repeat(64),
            lastStatus: "RUNNING",
          },
        ],
      },
    ],
  } as never);
  await expect(
    verifyLedgerWriterDeployment(f.ecs, target, { taskArn, imageDigest }),
  ).rejects.toThrow();
});
test("a service changing after task enumeration cannot publish stale readiness", async () => {
  const f = fixture();
  f.send.mockReset();
  f.mockTaskListing()
    .mockResolvedValueOnce({ tasks: f.tasks } as never)
    .mockResolvedValueOnce({
      services: [
        {
          ...f.service,
          taskDefinition: taskDefinitionArn + "1",
          deployments: f.service.deployments.map((deployment) => ({
            ...deployment,
            taskDefinition: taskDefinitionArn + "1",
          })),
        },
      ],
    } as never);
  await expect(
    verifyLedgerWriterDeployment(f.ecs, target, { taskArn, imageDigest }),
  ).rejects.toThrow();
});
