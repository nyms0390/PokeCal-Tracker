// The words the Replay page shows for a step and for a Pokémon's HP. English only, kept apart from the model
// (ui/replay-model.mjs), which gives structure and no wording. Pure, so the page and the tests share it.
const REF = /^(you|opp)\.(left|right)$/;
export const hpText = (hp) => (hp == null ? '—' : hp.pct != null ? `${hp.pct}%` : hp.max != null ? `${hp.cur} / ${hp.max}` : `${hp.cur}`);
const owner = (e) => (e.side === 'opp' ? 'Opposing ' : '');
const STAT_LABEL = { atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed', accuracy: 'accuracy', evasion: 'evasion' };
const STATUS_NAME = { slp: 'sleep', brn: 'burn', par: 'paralysis', frz: 'freeze', psn: 'poison', tox: 'bad poison' };
const CAUSE = { weather: 'weather', terrain: 'terrain', item: 'item', ability: 'ability', status: 'status', hazard: 'hazard', recoil: 'recoil', heal: 'healing', confusion: 'confusion', 'leech-seed': 'Leech Seed', bound: 'binding', curse: 'curse' };

// One line for a step, such as "Opposing Whimsicott used Tailwind". Names come from the field after the step.
export function stepText({ event: e, state }) {
  const name = (ref) => { const [side, slot] = ref.split('.'); return state.active[side]?.[slot]?.species ?? ref; };
  switch (e.type) {
    case 'turn': return `Turn ${e.n}`;
    case 'move': {
      const targets = (Array.isArray(e.targets) ? e.targets : []).filter((t) => typeof t === 'string' && REF.test(t));
      return `${owner(e)}${e.species} used ${e.move}${targets.length ? ` → ${targets.map(name).join(', ')}` : ''}`;
    }
    case 'hp': {
      const unit = e.unit === 'pct' ? '%' : '';
      const val = (v) => (v == null ? 'not read' : `${v}${unit}`);
      const named = e.cause === 'status' ? STATUS_NAME[e.status] : typeof e[e.cause] === 'string' ? e[e.cause] : null;
      const why = e.cause && e.cause !== 'move' ? ` (${named ?? CAUSE[e.cause] ?? e.cause})` : '';
      const fx = e.effect === 'super' ? ', super effective' : e.effect === 'resisted' ? ', resisted' : e.effect === 'immune' ? ', no effect' : '';
      const change = e.from == null && e.to == null ? 'HP changed, not read' : `${val(e.from)} → ${val(e.to)}`;
      return `${owner(e)}${e.species} ${change}${why}${fx}${e.crit ? ', critical hit' : ''}`;
    }
    case 'faint': return `${owner(e)}${e.species} fainted`;
    case 'switch': return `${owner(e)}${e.out ? `${e.out} → ` : 'sent out '}${e.in}`;
    case 'mega': return `${owner(e)}${e.species} Mega Evolved into ${e.form}`;
    case 'reveal': return `${owner(e)}${e.species}: ${e.item ?? e.ability} revealed`;
    case 'stat': return `${owner(e)}${e.species} ${Object.entries(e.stages ?? {}).map(([k, v]) => `${STAT_LABEL[k] ?? k} ${v > 0 ? '+' : ''}${v}`).join(', ')}`;
    case 'end': return e.draw ? 'Draw' : e.winner === 'you' ? 'You won' : e.winner === 'opp' ? 'You lost' : e.forfeit ? 'A side forfeited' : 'Game over';
    default: return e.type;
  }
}

// The HP line of a Pokémon on the field or on the bench. A change that was not read keeps the last value and says so.
export const hpLabel = (mon) => (mon.hpUnread ? `${hpText(mon.hp)} → not read` : mon.hp == null ? 'HP not read' : mon.hp.pct == null && mon.hp.max == null ? `${mon.hp.cur} HP` : hpText(mon.hp));
