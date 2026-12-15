// Where the pinned PokéCal dependency lives (node_modules/pokecal), for its catalogs in public/.
import { fileURLToPath } from 'node:url';

export const POKECAL_DIR = fileURLToPath(new URL('./', import.meta.resolve('pokecal/package.json')));
