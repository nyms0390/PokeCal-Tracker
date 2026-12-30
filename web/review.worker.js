// What works out Their sets (ui/review-worker.mjs), as the site runs it: beside the app, which goes on taking the
// pictures of a shared window.
import { serve } from './script-worker.mjs';

serve(() => import('../ui/review-worker.mjs'), { stays: true });
