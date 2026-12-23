// The editor the Replay page shows in place of a step: change it, delete it, add a step after it, start a
// new game at it, or join its game with the one before. The forms come from FIELDS in ui/log-edit.mjs, the
// same list the server checks a correction against.
import { el, clock } from './shared.js';
import { FIELDS, STEP_TYPES, STEP_NAME, SIDES, SLOTS, REFS, STATS, STATUSES } from './log-edit.mjs';

const OPTION_LABEL = { you: 'Yours', opp: 'Theirs', left: 'Left', right: 'Right', pct: '%', hp: 'Points', super: 'Super effective', resisted: 'Resisted', immune: 'No effect',
  move: 'Move', weather: 'Weather', terrain: 'Terrain', item: 'Item', ability: 'Ability', status: 'Status', hazard: 'Hazard', recoil: 'Recoil', heal: 'Healing', confusion: 'Confusion', 'leech-seed': 'Leech Seed', bound: 'Binding', curse: 'Curse' };
const STAT_LABEL = { atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
const STATUS_LABEL = { slp: 'Asleep', brn: 'Burned', par: 'Paralysed', frz: 'Frozen', psn: 'Poisoned', tox: 'Badly poisoned' };
const PLACE = { 'you.left': 'Your left', 'you.right': 'Your right', 'opp.left': 'Their left', 'opp.right': 'Their right' };

const labelled = (text, control, className = 'field') => el('label', { className }, el('span', { textContent: text }), control);
const select = (options, value, labels = {}, blank) => {
  const s = el('select', {}, ...(blank != null ? [el('option', { value: '', textContent: blank })] : []), ...options.map((o) => el('option', { value: o, textContent: labels[o] ?? OPTION_LABEL[o] ?? o })));
  s.value = value ?? '';
  return s;
};
const text = (value, list) => { const i = el('input', { type: 'text', value: value ?? '', autocomplete: 'off' }); if (list) i.setAttribute('list', list); return i; };
const number = (value) => el('input', { type: 'number', value: value ?? '', step: 'any', inputMode: 'decimal' });
const numberOf = (input) => (input.value.trim() === '' ? null : Number(input.value));

// HP on a choose screen as one box: "82%" or "120/202".
const hpToText = (hp) => (hp == null ? '' : hp.pct != null ? `${hp.pct}%` : `${hp.cur}/${hp.max}`);
function hpFromText(raw) {
  const s = raw.trim();
  if (!s) return null;
  const pct = s.match(/^(\d+(?:\.\d+)?)\s*%$/), points = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (pct) return { pct: Number(pct[1]) };
  if (points) return { cur: Number(points[1]), max: Number(points[2]) };
  return { pct: NaN }; // the server refuses it and says what HP may hold
}

// One field of FIELDS as a control. Returns { node, read() }, where read() gives the value to send.
function control(field, event, state) {
  const value = event[field.key];
  switch (field.kind) {
    case 'choice': {
      // A value the list does not have (the reader's own, or none at all) is offered as it is, so opening
      // the form never changes it.
      const options = value != null && !field.options.includes(value) ? [...field.options, value] : field.options;
      const s = select(options, value, {}, !field.required ? (field.nullable ? 'Not seen' : 'None') : value == null ? 'Not known' : null);
      return { node: labelled(field.label, s), read: () => s.value || null };
    }
    case 'species': case 'text': {
      const i = text(value, field.kind === 'species' ? 'pokemon-names' : null);
      return { node: labelled(field.label, i), read: () => i.value };
    }
    case 'number': {
      const i = number(value);
      if (field.nullable) i.placeholder = 'not read';
      return { node: labelled(field.label, i), read: () => numberOf(i) };
    }
    case 'flag': {
      const i = el('input', { type: 'checkbox', checked: !!value });
      return { node: el('label', { className: 'check' }, i, el('span', { textContent: field.label })), read: () => i.checked };
    }
    case 'targets': {
      const boxes = REFS.map((ref) => {
        const [side, slot] = ref.split('.');
        const name = state?.active?.[side]?.[slot]?.species;
        const i = el('input', { type: 'checkbox', checked: (value ?? []).includes(ref) });
        return { ref, i, node: el('label', { className: 'check' }, i, el('span', { textContent: name ? `${PLACE[ref]} (${name})` : PLACE[ref] })) };
      });
      return { node: el('fieldset', { className: 'wide' }, el('legend', { textContent: field.label }), ...boxes.map((b) => b.node)), read: () => boxes.filter((b) => b.i.checked).map((b) => b.ref) };
    }
    case 'stages': {
      const inputs = STATS.map((k) => { const i = number(value?.[k]); i.step = '1'; i.min = '-6'; i.max = '6'; i.placeholder = '0'; return { k, i }; });
      return {
        node: el('fieldset', { className: 'wide stages' }, el('legend', { textContent: field.label }), ...inputs.map(({ k, i }) => labelled(STAT_LABEL[k], i))),
        read: () => Object.fromEntries(inputs.map(({ k, i }) => [k, numberOf(i)]).filter(([, n]) => n)),
      };
    }
    case 'lineup': {
      const rows = SIDES.flatMap((side) => SLOTS.map((slot) => {
        const mon = value?.[side]?.[slot];
        const name = text(mon?.species, 'pokemon-names'), hp = text(hpToText(mon?.hp)), status = select(STATUSES, mon?.status, STATUS_LABEL, 'No status');
        const mega = el('input', { type: 'checkbox', checked: !!mon?.mega });
        hp.placeholder = '82% or 120/202';
        return { side, slot, name, hp, status, mega, node: el('div', { className: 'lineup-row' }, el('span', { className: 'lineup-head' }, el('span', { className: 'meta', textContent: PLACE[`${side}.${slot}`] }), el('label', { className: 'check' }, mega, el('span', { textContent: 'Mega' }))), labelled('Pokémon', name, 'field quiet'), labelled('HP', hp, 'field quiet'), labelled('Status', status, 'field quiet')) };
      }));
      return {
        node: el('fieldset', { className: 'wide' }, el('legend', { textContent: field.label }), ...rows.map((r) => r.node)),
        read: () => {
          const out = {};
          for (const r of rows) if (r.name.value.trim()) (out[r.side] ??= {})[r.slot] = { species: r.name.value, hp: hpFromText(r.hp.value), status: r.status.value || null, mega: r.mega.checked };
          return out;
        },
      };
    }
    default: return { node: el('span'), read: () => undefined };
  }
}

// The form for one type of step. read() gives every field; changed() only those that differ from how the form
// opened, so saving never rewrites a value the person did not touch.
function form(type, event, state) {
  const controls = FIELDS[type].map((field) => ({ field, ...control(field, event, state) }));
  const read = () => Object.fromEntries(controls.map((c) => [c.field.key, c.read()]));
  const opened = read();
  const changed = () => Object.fromEntries(Object.entries(read()).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(opened[k])));
  return { node: el('div', { className: 'editor-grid' }, ...controls.map((c) => c.node)), read, changed };
}

// The field of a replay step in the shape a choose screen has in the log.
function lineupOf(state) {
  const out = {};
  for (const side of SIDES) {
    for (const slot of SLOTS) {
      const mon = state.active?.[side]?.[slot];
      if (!mon || mon.fainted) continue;
      const base = mon.species.replace(/-Mega(-[XYZ])?$/, '');
      (out[side] ??= {})[slot] = { species: base, ...(mon.mega ? { mega: true } : {}), ...(mon.hp && (mon.hp.pct != null || mon.hp.max != null) ? { hp: mon.hp } : {}), ...(mon.status ? { status: mon.status } : {}) };
    }
  }
  return out;
}

// A sensible start for a step added after `event`: the same Pokémon, so most boxes are already right.
function blank(type, event, state) {
  const base = { type };
  for (const k of ['side', 'slot', 'species']) if (typeof event[k] === 'string' && FIELDS[type].some((f) => f.key === k)) base[k] = event[k];
  if (type === 'hp') Object.assign(base, { unit: event.unit ?? 'pct', cause: 'move' });
  // A new choose screen starts as the next turn with the field as it stands after this step.
  if (type === 'turn') Object.assign(base, { n: (state.turn ?? 0) + 1, active: lineupOf(state) });
  return base;
}

// editor({ step, index, canJoin, send, close }) -> the card.
//   step   the replay step being corrected (its event and the field after it)
//   index  the step's line in the whole log
//   send   (edit) => Promise; rejects with the server's reason
//   close  leaves edit mode
export function editor({ step, index, canJoin, send, close }) {
  const event = step.event;
  const card = el('div', { className: 'editor' });
  const problem = el('p', { className: 'status-line', hidden: true });
  problem.setAttribute('role', 'alert');
  const run = async (edit) => {
    problem.hidden = true;
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    try { await send({ ...edit, index }); } catch (e) {
      problem.textContent = e.message; problem.hidden = false;
      for (const b of card.querySelectorAll('button')) b.disabled = false;
    }
  };
  const button = (label, onClick, className = '') => { const b = el('button', { type: 'button', textContent: label, className }); b.addEventListener('click', onClick); return b; };
  const link = (label, onClick) => { const b = button(label, onClick, 'link'); return b; };

  function showChange() {
    const f = form(event.type, event, step.state);
    card.replaceChildren(
      el('h4', { textContent: `${clock(event.t) || 'No time'} · ${STEP_NAME[event.type] ?? event.type}` }),
      f.node, problem,
      el('div', { className: 'editor-actions' },
        button('Save', () => run({ op: 'update', fields: f.changed() }), 'primary'),
        button('Cancel', close),
        button('Delete', () => { if (confirm('Delete this step from the turn log?')) run({ op: 'delete' }); }, 'danger-text')),
      el('div', { className: 'editor-links' },
        link('Add a step after', showAdd),
        link('Start a new game here', () => { if (confirm('Start a new game at this step? Everything from here on moves to the new game.')) run({ op: 'split' }); }),
        canJoin ? link('Join with previous game', () => { if (confirm('Join this game with the one before it?')) run({ op: 'join' }); }) : null));
  }

  function showAdd() {
    const kind = select(STEP_TYPES.filter((t) => t !== 'turn').concat('turn'), 'hp', STEP_NAME);
    const holder = el('div');
    let f;
    const draw = () => { f = form(kind.value, blank(kind.value, event, step.state), step.state); holder.replaceChildren(f.node); };
    kind.addEventListener('change', draw);
    draw();
    card.replaceChildren(
      el('h4', { textContent: `New step after ${clock(event.t) || 'this one'}` }),
      labelled('Kind of step', kind), holder, problem,
      el('div', { className: 'editor-actions' },
        button('Add', () => run({ op: 'insert', event: { type: kind.value, ...f.read() } }), 'primary'),
        button('Back', showChange)));
  }

  showChange();
  return card;
}
