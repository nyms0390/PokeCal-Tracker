// What earlier moves left on a Pokémon or on this turn, as PokéCal's damage engine wants to be told: it works out one
// hit and assumes nothing happened before. PokéCal lists every such effect (BATTLE_EFFECTS) and every move whose power
// goes by what happened (`condition`); each is followed here, read by the engine from the states it is given
// (FROM_THE_STATE), or named in LEFT_OUT, CONDITION_LEFT_OUT or AFTER_A_FAILURE with the reason.
// test/review-history.test.js fails when PokéCal has one that is in none of them.
import { battleEffect, effectStateForCalc, setEffect, typeEffectIds } from 'pokecal/src/ui/battle-effects.js';
import { moveCondition } from 'pokecal/src/engine/move-effects.js';

// The effects a move leaves, by the move's id: on its user, or on whoever it is used on.
const ON_USER = { charge: 'charged', roost: 'roost', minimize: 'minimized' };
// The same, but only once the move has landed: blocked or missed, it leaves nothing.
const ON_USER_BY_A_HIT = { glaiverush: 'glaiveRush', burnup: 'burnup', doubleshock: 'doubleshock' };
const ON_TARGET = { soak: 'soak', magicpowder: 'magicpowder', forestscurse: 'forestscurse', trickortreat: 'trickortreat', electrify: 'electrified' };
const ON_HIT = { smackdown: 'smackedDown' };
const ONE_TURN = ['roost', 'electrified', 'switchedIn'];
const TYPE_CHANGERS = new Set(['protean', 'libero']);
// After these its types are another Pokémon's, or it is another Pokémon: its hits say nothing until it leaves.
const UNKNOWN_AFTER = new Set(['reflecttype', 'transform']);

export const FOLLOWED = new Set([...Object.values(ON_USER), ...Object.values(ON_USER_BY_A_HIT), ...Object.values(ON_TARGET), ...Object.values(ON_HIT), 'switchedIn', 'flashFireActive', 'typeChangeUsed', 'faintedAllyCount', 'itemConsumed']);
export const LEFT_OUT = {
  boosterEnergy: 'no Protosynthesis or Quark Drive in Pokémon Champions',
  iceFaceBroken: 'no Ice Face in Pokémon Champions',
  disguiseBroken: 'the hit that breaks it does no damage of its own; the next ones are plain hits',
  slowStartEnded: 'when it ends is not in the log',
  allyPlusMinus: "the partner's ability is rarely known",
  rivalry: 'the log has no sexes',
  reflecttype: 'takes the types the target has then: its hits are not counted (UNKNOWN_AFTER)',
  commanded: 'its stat changes are read as such',
};

// Moves whose power goes by what happened, and how it is seen. `h`: a snapshot, { left, hurt, hurtBy, lowered, turnMoves } up to the move.
const CONDITIONS = {
  assurance: (h, user, target) => h.hurt.has(target),
  avalanche: (h, user, target) => h.hurtBy.has(`${user}<${target}`),
  revenge: (h, user, target) => h.hurtBy.has(`${user}<${target}`),
  lashout: (h, user) => h.lowered.has(user),
  round: (h) => h.turnMoves.includes('round'),
  ...Object.fromEntries(['bodyslam', 'dragonrush', 'flyingpress', 'supercellslam', 'heatcrash', 'heavyslam'].map((id) => [id, (h, user, target) => Boolean(h.left.get(target)?.effects.includes('minimized'))])),
};
// These go by whether the user's last move failed. The log shows that an attack landed, or that there was no move before;
// after an attack with no hit read, or a status move (the log does not say whether one worked), it is open and what
// follows is not counted.
export const AFTER_A_FAILURE = new Set(['stompingtantrum', 'temperflare']);
// Conditions the engine reads from the two states it is given (a status, a held item): nothing to follow here.
export const FROM_THE_STATE = new Set(['acrobatics', 'hex', 'venoshock', 'barbbarrage', 'infernalparade', 'smellingsalts', 'wakeupslap', 'facade']);
// Conditions that are not followed: the engine takes them as not met.
export const CONDITION_LEFT_OUT = {
  earthquake: 'a target under ground (Dig) is hit only by this, and the log does not say where it is',
  surf: 'a target under water (Dive): as for Dig',
  whirlpool: 'a target under water (Dive): as for Dig',
};
export const followsCondition = (id) => Object.hasOwn(CONDITIONS, id);
export const FOLLOWED_CONDITIONS = Object.keys(CONDITIONS);

export class History {
  constructor() { this.clear(); }
  clear() { this.left = new Map(); this.newTurn(); }
  newTurn() {
    this.hurt = new Set(); this.hurtBy = new Set(); this.lowered = new Set(); this.turnMoves = []; this.moved = new Set();
    for (const [id, x] of this.left) this.left.set(id, { ...x, effects: x.effects.filter((e) => !ONE_TURN.includes(e)) });
  }
  // Who stands on the field when a turn begins; one that came in with no line read counts as come in now. One that a
  // lineup lacks has left only when that lineup shows both places of its side held by others: a lineup that was not
  // read takes nothing away.
  onField(ids, faintedOn) {
    const held = (side) => ids.filter((id) => id.startsWith(`${side}:`)).length;
    for (const id of [...this.left.keys()]) if (!ids.includes(id) && held(id.split(':')[0]) >= 2) this.left.delete(id);
    for (const id of ids) if (!this.left.has(id)) this.left.set(id, { effects: [], fallen: faintedOn(id) });
  }
  // It was switched out or fainted: what it carried ends.
  leaves(id) { this.left.delete(id); }
  comesIn(id, fallen) { this.left.set(id, { effects: ['switchedIn'], fallen }); }
  get(id) { return this.left.get(id) ?? { effects: [], fallen: 0 }; }
  add(id, effect) { const x = this.get(id); this.left.set(id, { ...x, effects: [...x.effects.filter((e) => e !== effect), effect] }); }
  drop(id, ...effects) { const x = this.get(id); this.left.set(id, { ...x, effects: x.effects.filter((e) => !effects.includes(e)) }); }

  // A move was used: call it once the board it meets is taken. shielded(id): it was behind Protect.
  uses(id, move, targets, shielded) {
    this.turnMoves.push(move.id);
    this.moved.add(id);
    this.drop(id, 'glaiveRush', 'electrified');
    if (move.type === 'Electric') this.drop(id, 'charged', 'struck');
    if (ON_USER[move.id]) this.add(id, ON_USER[move.id]);
    if (UNKNOWN_AFTER.has(move.id)) this.add(id, 'unknown');
    if (ON_TARGET[move.id]) for (const x of targets) if (!shielded(x)) this.add(x, ON_TARGET[move.id]);
    // Until a hit of it is read. What a move leaves on its user by hitting is open until then, unless every target
    // was behind Protect.
    const open = ON_USER_BY_A_HIT[move.id] && !(targets.length && targets.every((x) => shielded(x))) ? ON_USER_BY_A_HIT[move.id] : this.get(id).open === 'glaiveRush' ? null : this.get(id).open;
    this.left.set(id, { ...this.get(id), missed: true, open });
    // Protean and Libero change its type once while it stays in, by its first move.
    if (!this.get(id).type && move.id !== 'struggle') this.left.set(id, { ...this.get(id), type: move.type });
  }
  // An HP event of a move: whether it was a hit, and what it was hit with.
  hit(id, by, move, e) {
    const settled = () => { if (this.left.has(by) && this.left.get(by).open === ON_USER_BY_A_HIT[move?.id]) this.left.set(by, { ...this.left.get(by), open: null }); };
    if (e.effect === 'immune') { if (move?.type === 'Fire') this.add(id, 'flashFireActive'); settled(); return; }
    // The log also has an attack that may have missed (no result line, no HP lost): that is no hit. A knock-out is
    // one, whatever was read of the HP before it.
    if (!(e.effect || e.crit || e.to === 0 || (e.from != null && e.to != null && e.to < e.from))) return;
    settled();
    this.hurt.add(id);
    this.hurtBy.add(`${id}<${by}`);
    this.add(id, 'struck');
    if (this.left.has(by)) this.left.set(by, { ...this.left.get(by), missed: false });
    if (ON_USER_BY_A_HIT[move?.id]) this.add(by, ON_USER_BY_A_HIT[move.id]);
    if (ON_HIT[move?.id]) this.add(id, ON_HIT[move.id]);
  }
  hurtOtherwise(id, e) { if (e.from != null && e.to != null && e.to < e.from) this.hurt.add(id); }
  statChanged(id, stages) { if (Object.values(stages ?? {}).some((n) => n < 0)) this.lowered.add(id); }
  megaEvolves(id) { this.left.set(id, { ...this.get(id), type: null }); }
  // As it is now, for a board that must not change later. Its values are never changed in place.
  snapshot() { return { left: new Map(this.left), hurt: new Set(this.hurt), hurtBy: new Set(this.hurtBy), lowered: new Set(this.lowered), turnMoves: [...this.turnMoves], moved: new Set(this.moved) }; }
}

// An engine state with what `past` (a snapshot) left on Pokémon `id`. What only one ability makes of it is decided by
// the state's own ability, so a set with another ability is not touched.
export function withHistory(past, id, state) {
  const { effects, fallen, type } = past.left.get(id) ?? { effects: [], fallen: 0 };
  const ability = state.ability?.id ?? '';
  let s = { ...state, faintedAllyCount: fallen };
  for (const e of effects) if (battleEffect(e)) s = setEffect(s, e, true);
  if (ability === 'electromorphosis' && effects.includes('struck')) s = setEffect(s, 'charged', true);
  if (type && TYPE_CHANGERS.has(ability)) s = { ...s, typeChangeUsed: true, typeChangeType: type };
  return typeEffectIds(s).length || s.smackedDown ? effectStateForCalc(s) : s;
}
// What a move may have left on its user, when no hit of it was read: 'glaiveRush' (it takes double damage), or
// 'burnup' / 'doubleshock' (it lost a type). Until that is known, a hit it is in cannot be worked out.
export const openEffect = (past, id) => past.left.get(id)?.open ?? null;
export const mayHaveFailed = (past, id) => Boolean(past.left.get(id)?.missed);
export const unknownTypes = (past, id) => Boolean(past.left.get(id)?.effects.includes('unknown'));

// The engine's options for a move, from the turn so far. fallen: how many of the user's side have fainted by now.
export function historyOptions(past, move, user, target, fallen) {
  const holds = CONDITIONS[move.id];
  return {
    faintedAllyCount: fallen,
    targetMoved: past.moved.has(target), // Payback, Analytic: said either way, or the engine guesses it from the Speeds
    ...(holds && moveCondition(move) ? { conditionOverride: holds(past, user, target) } : {}),
  };
}
