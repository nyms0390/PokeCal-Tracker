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
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(intraOpNumThreads, Math.min(4, cores)) : 1;
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel, executionMode });
    // A live run asks for the next read while one is still going, which Node's runtime takes and this one does not:
    // here each read waits for the one before it.
    let last = Promise.resolve();
    return {
      inputNames: session.inputNames, outputNames: session.outputNames,
      run(feeds) { const mine = last.then(() => session.run(feeds)); last = mine.catch(() => {}); return mine; },
      release: () => last.then(() => session.release()),
    };
  },
};
