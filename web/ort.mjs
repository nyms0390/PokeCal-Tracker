// Stands in for onnxruntime-node on the site: the same runtime built for browsers (WebAssembly), from the site's own
// files. More than one thread needs a page the browser calls cross-origin isolated (web/_headers asks for it).
import * as ort from './ort/ort.wasm.min.mjs';
import { T } from './node/shared.mjs';

export const { Tensor } = ort;
export const InferenceSession = {
  async create(model, { intraOpNumThreads = 1, graphOptimizationLevel, executionMode } = {}) {
    ort.env.wasm.wasmPaths = new URL('ort/', T.base).href;
    // WebAssembly reads a line about three times slower than the same model does in Node (measured, docs/website.md),
    // so where the computer has the cores it gets up to four threads, not the two the reader asks for.
    const cores = Math.floor((globalThis.navigator?.hardwareConcurrency ?? 2) / 2);
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? T.ortThreads ?? Math.max(intraOpNumThreads, Math.min(4, cores)) : 1;
    // For a report of a slow reading (/api/web/said): what this browser gave it, and below how long a line takes.
    const told = (text) => globalThis.process?.stderr?.write(`${text}\n`);
    told(`reading: ${ort.env.wasm.numThreads} thread(s) of ${globalThis.navigator?.hardwareConcurrency ?? '?'}${globalThis.crossOriginIsolated ? '' : ' (the page is not cross-origin isolated)'}`);
    let ms = 0, lines = 0, runs = 0;
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel, executionMode });
    // A live run asks for the next read while one is still going, which Node's runtime takes and this one does not:
    // here each read waits for the one before it.
    let last = Promise.resolve();
    return {
      inputNames: session.inputNames, outputNames: session.outputNames,
      run(feeds) {
        const mine = last.then(async () => {
          const t0 = performance.now(), result = await session.run(feeds);
          ms += performance.now() - t0; lines += Object.values(feeds)[0].dims[0];
          if (++runs % 500 === 0) told(`reading: ${lines} lines so far, ${(ms / lines).toFixed(1)} ms each`);
          return result;
        });
        last = mine.catch(() => {});
        return mine;
      },
      release: () => last.then(() => session.release()),
    };
  },
};
