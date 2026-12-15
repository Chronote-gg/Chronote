/** @jest-environment node */
import { config } from "../src/services/configService";
import { serveWebApplication } from "./fixtures/webserver";

jest.mock("../src/services/sessionStore", () => ({
  DynamoSessionStore: jest.requireActual("express-session").MemoryStore,
}));

test("Desktop meeting reads, edits and imports require a bearer even with an active portal session", async () => {
  const original = config.mock.enabled;
  config.mock.enabled = true;
  try {
    const { origin, server } = await serveWebApplication();
    try {
      for (const path of ["meetings", "meetings/edit", "media", "audio"]) {
        const response = await fetch(origin + "/api/desktop/" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ error: "invalid_token" });
      }
    } finally {
      await server[Symbol.asyncDispose]();
    }
  } finally {
    config.mock.enabled = original;
  }
});
