// The reader (track.mjs), as the site runs it: in a worker, started by live.mjs as Node would start the script.
import { serve } from './script-worker.mjs';

serve(() => import('../track.mjs'));
