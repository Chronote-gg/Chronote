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

async function hasReadyConnector({ aws, cluster, service, definition, ready }) {
  if (!productionConnector(definition)) return true;
  const arns = ready.map((worker) => worker.taskArn).filter(Boolean);
  if (!arns.length) return false;
  const { tasks } = await aws("ecs", "describe-tasks", {
    cluster,
    tasks: arns,
  });
  return tasks.some(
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
