"use strict";

function productionConnector(definition) {
  return definition.containerDefinitions.find(
    (container) => container.name === "production-cloudflared",
  );
}

function requireProductionRoute(service, definition, prefix) {
  if (prefix !== "meeting-notes-prod" || service.loadBalancers?.length) return;
  const connector = productionConnector(definition);
  if (!connector?.healthCheck)
    throw new Error("Unbound production service requires a checked tunnel");
}

async function hasReadyConnector({
  aws,
  log,
  cluster,
  service,
  definition,
  ready,
}) {
  if (!productionConnector(definition)) return true;
  const arns = ready.map((worker) => worker.taskArn).filter(Boolean);
  if (!arns.length) return false;
  // A failed read proves nothing. The bounded wait polls the registry again
  // before checking ECS so a retry cannot rely on a stale worker heartbeat.
  let response;
  try {
    response = await aws("ecs", "describe-tasks", { cluster, tasks: arns });
  } catch {
    log("Connector status unavailable for this poll");
    return false;
  }
  return response.tasks.some(
    (task) =>
      arns.includes(task.taskArn) &&
      task.group === "service:" + service &&
      task.taskDefinitionArn === definition.taskDefinitionArn &&
      task.desiredStatus === "RUNNING" &&
      task.lastStatus === "RUNNING" &&
      task.healthStatus === "HEALTHY" &&
      task.containers.some(
        (container) =>
          container.name === "production-cloudflared" &&
          container.lastStatus === "RUNNING" &&
          container.healthStatus === "HEALTHY",
      ),
  );
}

module.exports = {
  productionConnector,
  requireProductionRoute,
  hasReadyConnector,
};
