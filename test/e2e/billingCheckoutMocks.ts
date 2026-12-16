import type { Page } from "@playwright/test";

export function checkoutRejection(message: string) {
  return {
    status: 400,
    json: [
      {
        error: {
          message,
          code: -32600,
          data: { code: "BAD_REQUEST", httpStatus: 400 },
        },
      },
    ],
  };
}

export function checkoutSuccess(url: string) {
  return { json: [{ result: { data: { url } } }] };
}

export async function recordRejectedCheckouts(page: Page, message: string) {
  const requests: unknown[] = [];
  await page.route("**/trpc/billing.checkout*", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill(checkoutRejection(message));
  });
  return requests;
}

export async function holdCheckout(
  page: Page,
  response:
    ReturnType<typeof checkoutSuccess> | ReturnType<typeof checkoutRejection>,
) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/trpc/billing.checkout*", async (route) => {
    requests++;
    await held;
    await route.fulfill(response);
  });
  return { release, requestCount: () => requests };
}
