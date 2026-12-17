import { ECSClient } from "@aws-sdk/client-ecs";
import type { LedgerWriterDeployment } from "../../src/types/ledgerWriterDeployment";
import type { PurchaseAttempt } from "../../src/types/purchase";

export function writerInvoice(
  sample: Pick<PurchaseAttempt, "guildId" | "attemptId">,
) {
  return {
    id: "in",
    customer: "cus",
    livemode: false,
    status: "paid",
    amount_remaining: 0,
    billing_reason: "subscription_create",
    parent: {
      subscription_details: {
        subscription: "sub",
        metadata: {
          guild_id: sample.guildId,
          purchase_attempt_id: sample.attemptId,
          discord_id: "payer",
        },
      },
    },
    lines: {
      has_more: false,
      data: [
        {
          quantity: 1,
          pricing: { price_details: { price: "price" } },
          parent: {
            subscription_item_details: {
              subscription: "sub",
              proration: false,
            },
          },
        },
      ],
    },
  };
}

export function writerDeploymentFixture(deployment: LedgerWriterDeployment) {
  const ecs = new ECSClient({ region: "us-east-1" });
  const service = {
    serviceArn: deployment.serviceArn,
    serviceName: "api",
    clusterArn: deployment.clusterArn,
    status: "ACTIVE",
    taskDefinition: deployment.taskDefinitionArn,
    desiredCount: 1,
    runningCount: 1,
    pendingCount: 0,
    deployments: [
      {
        status: "PRIMARY",
        taskDefinition: deployment.taskDefinitionArn,
        rolloutState: "COMPLETED",
      },
    ],
  };
  const tasks = deployment.taskArns.map((taskArn) => ({
    taskArn,
    clusterArn: deployment.clusterArn,
    lastStatus: "RUNNING",
    desiredStatus: "RUNNING",
    taskDefinitionArn: deployment.taskDefinitionArn,
    containers: [
      {
        name: "api",
        imageDigest: deployment.imageDigest,
        lastStatus: "RUNNING",
      },
    ],
  }));
  const send = jest.spyOn(ecs, "send");
  const mockTaskListing = () =>
    send
      .mockResolvedValueOnce({ services: [service] } as never)
      .mockResolvedValueOnce({ taskArns: deployment.taskArns } as never);
  mockTaskListing()
    .mockResolvedValueOnce({ tasks } as never)
    .mockResolvedValueOnce({ services: [service] } as never);
  return { ecs, send, service, tasks, mockTaskListing };
}
