import { expect, test } from "@playwright/test";

test("the mock backend starts for the browser suites", async ({ request }) => {
  const health = await request.get("http://127.0.0.1:3001/health");
  await expect(health).toBeOK();
});
