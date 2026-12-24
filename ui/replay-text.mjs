// The words the Battle page shows for a step and for a Pokémon's HP, in the page's language (ui/i18n.mjs). Kept apart from
// the model (ui/replay-model.mjs), which gives structure and no wording. Pure, so the page and the tests share it.
import { listOf, nameOf, t } from './i18n.mjs';

const REF = /^(you|opp)\.(left|right)$/;
export const hpText = (hp) => (hp == null ? '—' : hp.pct != null ? `${hp.pct}%` : hp.max != null ? `${hp.cur} / ${hp.max}` : `${hp.cur}`);
const mon = (species) => nameOf('pokemon', species);
const who = (e, species = e.species) => (e.side === 'opp' ? t('Opposing {name}', { name: mon(species) }) : mon(species));
const STAT_LABEL = { atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed', accuracy: 'accuracy', evasion: 'evasion' };
const STATUS_NAME = { slp: 'sleep', brn: 'burn', par: 'paralysis', frz: 'freeze', psn: 'poison', tox: 'bad poison' };
const CAUSE = { weather: 'weather', terrain: 'terrain', item: 'item', ability: 'ability', status: 'status', hazard: 'hazard', recoil: 'recoil', heal: 'healing', confusion: 'confusion', 'leech-seed': 'Leech Seed', bound: 'binding', curse: 'curse' };

// What changed the HP: the status, the item or ability by name, or the kind of cause.
function causeText(e) {
  if (e.cause === 'status' && STATUS_NAME[e.status]) return t(STATUS_NAME[e.status]);
  const named = e.cause !== 'status' && typeof e[e.cause] === 'string' ? e[e.cause] : null;
  if (named) return e.cause === 'item' || e.cause === 'ability' ? nameOf(e.cause, named) : t(named);
  return t(CAUSE[e.cause] ?? e.cause);
}

// One line for a step, such as "Opposing Whimsicott used Tailwind". Names come from the field after the step.
export function stepText({ event: e, state }) {
  const name = (ref) => { const [side, slot] = ref.split('.'); const m = state.active[side]?.[slot]; return m ? mon(m.species) : ref; };
  switch (e.type) {
    case 'turn': return t('Turn {n}', { n: e.n });
    case 'move': {
      const targets = (Array.isArray(e.targets) ? e.targets : []).filter((x) => typeof x === 'string' && REF.test(x));
      return `${t('{who} used {move}', { who: who(e), move: nameOf('move', e.move) })}${targets.length ? ` → ${listOf(targets.map(name))}` : ''}`;
    }
    case 'hp': {
      const unit = e.unit === 'pct' ? '%' : '';
      const val = (v) => (v == null ? t('not read') : `${v}${unit}`);
      const why = e.cause && e.cause !== 'move' ? t(' ({why})', { why: causeText(e) }) : '';
      const fx = e.effect === 'super' ? t(', super effective') : e.effect === 'resisted' ? t(', resisted') : e.effect === 'immune' ? t(', no effect') : '';
      const change = e.from == null && e.to == null ? t('HP changed, not read') : `${val(e.from)} → ${val(e.to)}`;
      return `${who(e)} ${change}${why}${fx}${e.crit ? t(', critical hit') : ''}`;
    }
    case 'faint': return t('{who} fainted', { who: who(e) });
    case 'switch': return e.out ? `${who(e, e.out)} → ${mon(e.in)}` : t(e.side === 'opp' ? 'Opposing sent out {name}' : 'sent out {name}', { name: mon(e.in) });
    case 'mega': return t('{who} Mega Evolved into {form}', { who: who(e), form: mon(e.form) });
    case 'reveal': return t('{who}: {what} revealed', { who: who(e), what: e.item != null ? nameOf('item', e.item) : nameOf('ability', e.ability) });
    case 'stat': return `${who(e)} ${listOf(Object.entries(e.stages ?? {}).map(([k, v]) => `${t(STAT_LABEL[k] ?? k)} ${v > 0 ? '+' : ''}${v}`))}`;
    case 'end': return t(e.draw ? 'Draw' : e.winner === 'you' ? 'You won' : e.winner === 'opp' ? 'You lost' : e.forfeit ? 'A side forfeited' : 'Game over');
    default: return e.type;
  }
}

// The HP line of a Pokémon on the field or on the bench. A change that was not read keeps the last value and says so.
export const hpLabel = (m) => (m.hpUnread ? t('{hp} → not read', { hp: hpText(m.hp) }) : m.hp == null ? t('HP not read') : m.hp.pct == null && m.hp.max == null ? `${m.hp.cur} HP` : hpText(m.hp));
