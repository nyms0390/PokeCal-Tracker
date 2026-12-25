// Name lookup from PokéCal's slim catalogs: zh-TW aliases + English names -> English catalog name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POKECAL_DIR } from './pokecal.mjs';

// The pinned PokéCal dependency, for public/web/*.json.
export const REPO = POKECAL_DIR;

export function levenshtein(a, b) {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[B.length];
}

function table(repo, file, filter = () => true) {
  const entries = JSON.parse(readFileSync(join(repo, 'public/web', file), 'utf8')).filter(filter);
  const keys = [];
  for (const e of entries) {
    for (const alias of e.aliases ?? []) keys.push({ key: alias.normalize('NFKC').replace(/\s+/g, '').toLowerCase(), name: e.name, entry: e });
    keys.push({ key: e.name.toLowerCase(), name: e.name, entry: e });
  }
  // English battle text names the base species ("Floette") where the catalog only has a forme
  // ("Floette-Eternal", the Champions Floette): add the base name for non-Mega formes, named as in battle.
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries) {
    if (e.baseSpecies && !names.has(e.baseSpecies) && !/-Mega/.test(e.name)) {
      names.add(e.baseSpecies);
      keys.push({ key: e.baseSpecies.toLowerCase(), name: e.baseSpecies, entry: e });
    }
  }
  return { entries, keys };
}

export function loadLexicon(repo = REPO) {
  // Base forms only for species (Mega forms share the zh alias; megas come from messages).
  return {
    pokemon: table(repo, 'pokemon.json', (e) => !e.forme || !/Mega/.test(e.forme)),
    allPokemon: JSON.parse(readFileSync(join(repo, 'public/web/pokemon.json'), 'utf8')),
    moves: table(repo, 'moves.json'),
    items: table(repo, 'items.json'),
    abilities: table(repo, 'abilities.json'),
  };
}

// Fuzzy match. `prefer` is a list of English names tried first with a looser threshold.
// Returns {name, dist, conf} or null.
export function match(tab, raw, { prefer = [] } = {}) {
  const text = (raw ?? '').normalize('NFKC').replace(/\s+/g, '');
  if (!text) return null;
  const lower = text.toLowerCase();
  const scan = (keys, maxRatio) => {
    let best = null;
    for (const k of keys) {
      const d = levenshtein(lower, k.key);
      if (!best || d < best.dist || (d === best.dist && k.key.length > best.key.length)) best = { ...k, dist: d };
    }
    if (!best) return null;
    const len = Math.max([...best.key].length, [...lower].length);
    return best.dist <= Math.floor(len * maxRatio) ? best : null;
  };
  const preferred = prefer.length ? scan(tab.keys.filter((k) => prefer.includes(k.name)), 0.5) : null;
  const any = scan(tab.keys, 0.34);
  let best = preferred;
  if (!best || (any && any.dist < best.dist)) best = any ?? preferred;
  if (!best) return null;
  return { name: best.name, dist: best.dist, conf: best.dist === 0 ? 'sure' : best.dist === 1 ? 'likely' : 'unsure' };
}

// Its Mega Stone tells apart the forms of a species that has two (Lucarionite, Lucarionite Z).
export function megaForm(lex, species, stone = null) {
  const letter = stone?.match(/ ([XYZ])$/)?.[1];
  const form = `${species}-Mega${letter ? `-${letter}` : ''}`;
  return lex.allPokemon.some((p) => p.name === form) ? form : `${species}-Mega`;
}

// Whether `name` is one the parser writes for a real Pokémon: a catalog entry, a base species the catalog has only
// as formes ("Floette" for Floette-Eternal), or a Mega read without its X or Y ("Raichu-Mega"). A nickname is not.
export function speciesName(lex, name) {
  const n = String(name ?? '').replace(/-Mega.*$/, '');
  return !!n && lex.allPokemon.some((p) => p.name === n || p.baseSpecies === n);
}

// A form a Pokémon takes during a battle and leaves again (or only ever has there): never the form it is on a team.
const IN_BATTLE = /-(?:Mega|Gmax|Totem|Blade|Hero|Hangry|Busted|Sunny|Rainy|Snowy|Bond)(?:-|$)/;
export const battleForm = (name) => IN_BATTLE.test(String(name ?? ''));
// Whether two catalog entries are the same Pokémon in everything the catalog holds about a battle: base stats, types
// and abilities. Such forms differ only in looks (Vivillon's patterns) or in something no reading goes by (which stat
// Order Up raises for each Tatsugiri).
export const sameInBattle = (a, b) => ['baseStats', 'types'].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
  && JSON.stringify([...(a.abilities ?? [])].sort()) === JSON.stringify([...(b.abilities ?? [])].sort());
