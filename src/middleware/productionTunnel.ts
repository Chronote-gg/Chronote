import { isIP } from "node:net";
import type { RequestHandler } from "express";

// The ALB connects from the VPC. Only the co-located connector reaches this
// listener over loopback, behind the dedicated mTLS origin and viewer function.
export function productionTunnel(origin: string | undefined): RequestHandler {
  if (!origin || origin !== origin.trim())
    throw new Error("Missing or invalid production tunnel origin");
  return (req, res, next) => {
    const peer = req.socket.remoteAddress;
    if (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1") {
      next();
      return;
    }

    const viewer = req.headers["x-chronote-viewer-ip"];
    if (
      req.headers.host !== origin ||
      typeof viewer !== "string" ||
      !isIP(viewer)
    ) {
      res.sendStatus(403);
      return;
    }

    req.headers.host = "api.chronote.gg";
    req.headers["x-forwarded-host"] = req.headers.host;
    req.headers["x-forwarded-proto"] = "https";
    req.headers["x-forwarded-for"] = viewer;
    delete req.headers["x-chronote-viewer-ip"];
    delete req.headers.forwarded;
    res.setHeader("Cache-Control", "private, no-store, no-transform");
    // The runtime serves /health before Express. Only mark requests that
    // actually passed the connector Host and viewer checks above.
    if (req.method === "GET" && req.path === "/api/ingress-health") {
      res.setHeader("X-Chronote-Ingress", "production-tunnel");
      res.statusCode = 204;
      res.end();
      return;
    }
    res.on("finish", () => {
      if (res.statusCode >= 500 && res.statusCode < 600) {
        process.stdout.write('{"ChronoteProductionTunnel":"Origin5xx"}\n');
      }
    });
    next();
  };
}
