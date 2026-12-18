// DIAGNOSTIC ONLY, do not merge: times ts-jest per file. Jest calls process only on a
// transform cache miss, so a module evaluated again from cache adds nothing here.
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const tsJest = require("ts-jest").default;

module.exports = {
  createTransformer(options) {
    const inner = tsJest.createTransformer(options);
    const stats = (performance.__diagTransform ??= { totalMs: 0, count: 0 });
    const timed = (filename, work) => {
      const start = performance.now();
      try {
        return work();
      } finally {
        const ms = performance.now() - start;
        stats.totalMs += ms;
        stats.count += 1;
        if (ms >= 200)
          process.stderr.write(
            `[diag-transform] file=${path.relative(process.cwd(), filename)} ms=${Math.round(ms)}\n`,
          );
      }
    };
    return {
      canInstrument: inner.canInstrument,
      getCacheKey: (...args) => inner.getCacheKey(...args),
      getCacheKeyAsync: (...args) => inner.getCacheKeyAsync(...args),
      process: (source, filename, transformOptions) =>
        timed(filename, () =>
          inner.process(source, filename, transformOptions),
        ),
    };
  },
};
