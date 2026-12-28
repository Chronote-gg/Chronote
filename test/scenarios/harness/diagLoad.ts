// DIAGNOSTIC ONLY, do not merge: times a module load through the hook that
// test/deployment/integrationDiagnostics.ts installs, or just runs it without that hook.
export function diagLoad<T>(name: string, work: () => Promise<T>): Promise<T> {
  const timed = (
    globalThis as {
      __diagTimedLoad?: <R>(name: string, work: () => Promise<R>) => Promise<R>;
    }
  ).__diagTimedLoad;
  return timed ? timed(name, work) : work();
}
