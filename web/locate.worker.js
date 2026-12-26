import { T } from './node/shared.mjs';
// What finds the game in a shared picture (reader/locate-worker.mjs), as the site runs it.
import { serve } from './script-worker.mjs';

// The finder looks now and then beside a reader that reads all the time: one thread, so the reader keeps its own.
T.ortThreads = 1;
serve(() => import('../reader/locate-worker.mjs'), { stays: true });
