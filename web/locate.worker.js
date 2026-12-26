// What finds the game in a shared picture (reader/locate-worker.mjs), as the site runs it.
import { serve } from './script-worker.mjs';

serve(() => import('../reader/locate-worker.mjs'), { stays: true });
