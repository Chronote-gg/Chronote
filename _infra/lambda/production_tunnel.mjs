import { get } from "node:https";
import process from "node:process";
import {
  CloudWatchClient,
  GetMetricStatisticsCommand,
} from "@aws-sdk/client-cloudwatch";
import {
  DescribeTasksCommand,
  ECSClient,
  ListTasksCommand,
} from "@aws-sdk/client-ecs";

const MINUTE = 60_000;
const CHECK_TIMEOUT = 5000;
// Cover the five-minute start period and three 15-second health retries.
const STARTUP_GRACE = 6 * MINUTE;

function fetchHealth(hostname, servername, path) {
  return new Promise((resolve, reject) => {
    const request = get(
      {
        hostname,
        servername,
        headers: { Host: servername, "Cache-Control": "no-cache" },
        path: path + "?probe=" + Date.now(),
        signal: AbortSignal.timeout(CHECK_TIMEOUT),
        agent: false,
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
          if (body.length > 16384) response.destroy(new Error("Invalid probe"));
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    request.on("error", reject);
  });
}

function freshEdge({ headers }) {
  return (
    headers["x-amz-cf-id"] &&
    !headers.age &&
    !/hit|stale|revalidated|updating/i.test(headers["cf-cache-status"] ?? "")
  );
}

async function tunnelHealthy(hostname, api, request) {
  const [worker, route] = await Promise.all([
    request(hostname, api, "/health"),
    request(hostname, api, "/api/ingress-health"),
  ]);
  return (
    worker.status === 200 &&
    freshEdge(worker) &&
    JSON.parse(worker.body).status === "healthy" &&
    route.status === 204 &&
    freshEdge(route) &&
    route.headers["x-chronote-ingress"] === "production-tunnel" &&
    /(?:^|,)\s*no-store\s*(?:,|$)/i.test(route.headers["cache-control"] ?? "")
  );
}

// A direct request to /health must fail at Cloudflare. A middleware 403 on
// the application probe alone could conceal a missing mTLS rule.
export async function routeHealthy(env, request = fetchHealth) {
  const { API, EDGE, ORIGIN, ACTIVE } = env;
  const [direct, ...routes] = await Promise.all([
    request(ORIGIN, ORIGIN, "/health"),
    tunnelHealthy(EDGE, API, request),
    ...(ACTIVE === "true" ? [tunnelHealthy(API, API, request)] : []),
  ]);
  return direct.status === 403 && routes.every(Boolean);
}

function runningHealthy(resource) {
  return (
    resource?.lastStatus === "RUNNING" && resource.healthStatus === "HEALTHY"
  );
}

// ECS reports desired RUNNING while a replacement is still pulling its image.
// Bound provisioning and connector startup separately. Unknown status or
// missing timestamps cannot establish a grace period.
function connectorStarting(task, connector, now) {
  if (
    connector?.lastStatus === "STOPPED" ||
    connector?.healthStatus === "UNHEALTHY" ||
    task.healthStatus === "UNHEALTHY"
  )
    return false;
  const provisioning = ["PROVISIONING", "PENDING", "ACTIVATING"].includes(
    task.lastStatus,
  );
  if (!provisioning && task.lastStatus !== "RUNNING") return false;
  const since = provisioning ? task.createdAt : task.startedAt;
  const age = now - since;
  return age >= 0 && age < STARTUP_GRACE;
}

// An older, still-recording task can answer /health throughout a rollout.
// Inspect both generations, including a stopped nonessential connector.
export function connectorsHealthy(tasks, now, albOnlyDefinition) {
  let checked = 0;
  for (const task of tasks) {
    // ECS can start stopping a task between ListTasks and DescribeTasks.
    if (task.desiredStatus === "STOPPED") continue;
    const connector = task.containers?.find(
      (container) => container.name === "production-cloudflared",
    );
    // The saved prepare plan identified this exact definition as ALB-only.
    // Never ignore a stopped connector or count the old task as healthy.
    if (
      !connector &&
      albOnlyDefinition &&
      task.taskDefinitionArn === albOnlyDefinition
    )
      continue;
    if (runningHealthy(task) && runningHealthy(connector)) checked++;
    else if (!connectorStarting(task, connector, now)) return false;
  }
  return checked > 0;
}

async function connectorHealth(
  { CLUSTER, SERVICE, ACTIVE, ALB_ONLY_DEFINITION },
  now,
) {
  const client = new ECSClient({ maxAttempts: 2 });
  const { taskArns, nextToken } = await client.send(
    new ListTasksCommand({ cluster: CLUSTER, serviceName: SERVICE }),
  );
  if (!taskArns?.length || nextToken) return false;
  const { tasks, failures } = await client.send(
    new DescribeTasksCommand({ cluster: CLUSTER, tasks: taskArns }),
  );
  return (
    !failures?.length &&
    tasks?.length === taskArns.length &&
    connectorsHealthy(
      tasks,
      now,
      ACTIVE === "false" ? ALB_ONLY_DEFINITION : undefined,
    )
  );
}

// A percentage averaged over a whole hour loses the request weights.
// Reconstruct counts per minute, then sum the two rolling windows.
export function edgeErrors(requests, rates, end) {
  const byMinute = new Map(
    rates.map(({ Timestamp, Average }) => [Number(Timestamp), Average]),
  );
  let burst = 0;
  let sustained = 0;
  let newest = 0;
  for (const { Timestamp, Sum } of requests) {
    const time = Number(Timestamp);
    const rate = byMinute.get(time);
    if (!Number.isFinite(rate) || !Number.isFinite(Sum))
      throw new Error("Incomplete edge metrics");
    const failures = Math.round((Sum * rate) / 100);
    if (time >= end - 5 * MINUTE) burst += failures;
    sustained += failures;
    newest = Math.max(time, newest);
  }
  if (newest < end - 3 * MINUTE) throw new Error("Stale edge metrics");
  return { EdgeBurst: burst, EdgeSustained: sustained };
}

async function readEdge({ DISTRIBUTION }, now) {
  const client = new CloudWatchClient({ maxAttempts: 2 });
  const end = Math.floor(now / MINUTE) * MINUTE - 2 * MINUTE;
  const sample = async (MetricName, statistic) => {
    const result = await client.send(
      new GetMetricStatisticsCommand({
        Namespace: "AWS/CloudFront",
        Dimensions: [
          { Name: "DistributionId", Value: DISTRIBUTION },
          { Name: "Region", Value: "Global" },
        ],
        MetricName,
        StartTime: new Date(end - 60 * MINUTE),
        EndTime: new Date(end),
        Period: 60,
        Statistics: [statistic],
      }),
    );
    return result.Datapoints;
  };
  const [requests, rates] = await Promise.all([
    sample("Requests", "Sum"),
    sample("5xxErrorRate", "Average"),
  ]);
  return edgeErrors(requests, rates, end);
}

export async function handler() {
  const now = Date.now();
  const env = process.env;
  const [route, connectors, edge] = await Promise.all([
    routeHealthy(env).catch(() => false),
    connectorHealth(env, now).catch(() => false),
    // Omit both metrics if the source is unavailable. Missing data pages.
    readEdge(env, now).catch(() => ({})),
  ]);
  const values = {
    RouteHealthy: Number(route),
    ConnectorsHealthy: Number(connectors),
    ...edge,
  };
  // Only aggregate counts enter persistent logs. Never write responses,
  // headers, worker metadata, or SDK errors.
  process.stdout.write(
    JSON.stringify({
      _aws: {
        Timestamp: now,
        CloudWatchMetrics: [
          {
            Namespace: env.NAMESPACE,
            Dimensions: [[]],
            Metrics: Object.keys(values).map((Name) => ({
              Name,
              Unit: "Count",
            })),
          },
        ],
      },
      ...values,
    }) + "\n",
  );
}
