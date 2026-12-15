import {
  createServer,
  type IncomingMessage,
  type RequestListener,
} from "node:http";
import { hasBeenReady } from "./workerRegistry";

/** The connector's own readiness endpoint lives only in this task's network namespace. */
export async function connectorIsReady(
  shutdown: AbortSignal,
): Promise<boolean> {
  try {
    const response = await fetch("http://127.0.0.1:20241/ready", {
      signal: AbortSignal.any([shutdown, AbortSignal.timeout(2_000)]),
      redirect: "error",
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
}

function connectorStartStatus(
  request: IncomingMessage,
  application: RequestListener | undefined,
  canStartConnector: (() => boolean) | undefined,
): number {
  const { remoteAddress, localPort } = request.socket;
  if (
    !canStartConnector ||
    request.method !== "GET" ||
    (remoteAddress !== "127.0.0.1" && remoteAddress !== "::ffff:127.0.0.1") ||
    request.headers.host !== `127.0.0.1:${localPort}`
  )
    return 404;
  return application && canStartConnector() ? 200 : 503;
}

/** One listener answers health from boot; application routes attach once the web server is built. */
export async function startRuntimeHealthServer(
  port: number,
  canStartConnector?: () => boolean,
) {
  let application: RequestListener | undefined;
  let closing: Promise<void> | undefined;
  const server = createServer((request, response) => {
    let path: string;
    try {
      path = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ status: "invalid_request_target" }));
      return;
    }
    // The sidecar must start before the first ready registry write. Neither
    // the public ALB nor a request forwarded through the tunnel may use this.
    if (path === "/internal/connector-start") {
      const status = connectorStartStatus(
        request,
        application,
        canStartConnector,
      );
      response.writeHead(status, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (path === "/health") {
      const healthy = hasBeenReady();
      response.writeHead(healthy ? 200 : 503, {
        "Content-Type": "application/json",
      });
      response.end(
        JSON.stringify({ status: healthy ? "healthy" : "starting" }),
      );
      return;
    }
    if (application) {
      application(request, response);
      return;
    }
    response.writeHead(503, {
      "Content-Type": "application/json",
      "Retry-After": "5",
    });
    response.end(JSON.stringify({ status: "warming" }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  return {
    server,
    activate(handler: RequestListener) {
      if (application)
        throw new Error("Application listener already installed");
      application = handler;
    },
    close: () => {
      closing ??= new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      return closing;
    },
  };
}
export type RuntimeHealthServer = Awaited<
  ReturnType<typeof startRuntimeHealthServer>
>;
