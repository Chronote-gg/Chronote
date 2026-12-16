import type { NodeHttpHandler } from "@smithy/node-http-handler";

type RequestOptions = NonNullable<Parameters<NodeHttpHandler["handle"]>[1]>;

export function heldSdkRequest() {
  const started = Promise.withResolvers<void>();
  const state = { settled: false, watchdogFired: false };

  async function waitForAbort(
    signal: NonNullable<RequestOptions["abortSignal"]>,
  ) {
    try {
      return await new Promise<never>((_resolve, reject) => {
        const abort = () => {
          clearTimeout(watchdog);
          signal.onabort = null;
          reject(
            Object.assign(new Error("generated abort"), { name: "AbortError" }),
          );
        };
        const watchdog = setTimeout(() => {
          state.watchdogFired = true;
          abort();
        }, 1000);
        signal.onabort = abort;
        started.resolve();
      });
    } finally {
      state.settled = true;
    }
  }

  return { started: started.promise, waitForAbort, state };
}

export async function expectSdkAbort({
  task,
  started,
  controller,
}: {
  task: Promise<unknown>;
  started: Promise<void>;
  controller: AbortController;
}) {
  const rejected = expect(task).rejects.toHaveProperty("name", "AbortError");
  await started;
  controller.abort();
  await rejected;
}
