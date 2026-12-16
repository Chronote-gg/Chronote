import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";

export async function startMeetingStream(
  onConnect: (response: ServerResponse) => void,
) {
  const clients = new Set<ServerResponse>();
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5173",
      "Access-Control-Allow-Credentials": "true",
    });
    clients.add(response);
    response.on("close", () => clients.delete(response));
    onConnect(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing synthetic SSE address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    broadcast(payload: string) {
      for (const client of clients) client.write(payload);
    },
    async close() {
      for (const client of clients) client.end();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
