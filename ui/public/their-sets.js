// "Their sets" on the Battle page: which items and spreads of each opposing Pokémon fit what happened. The server works
// it out (ui/review-view.mjs); this file draws it. A set is drawn as PokéCal draws one: the nature line and six stat cells.
import { api, el } from './shared.js';

const STATS = [['hp', 'HP'], ['atk', 'Atk'], ['def', 'Def'], ['spa', 'SpA'], ['spd', 'SpD'], ['spe', 'Spe']];
const NATURES = { Lonely: 'atk def', Brave: 'atk spe', Adamant: 'atk spa', Naughty: 'atk spd', Bold: 'def atk', Relaxed: 'def spe', Impish: 'def spa', Lax: 'def spd', Timid: 'spe atk', Hasty: 'spe def', Jolly: 'spe spa', Naive: 'spe spd', Modest: 'spa atk', Mild: 'spa def', Quiet: 'spa spe', Rash: 'spa spd', Calm: 'spd atk', Gentle: 'spd def', Sassy: 'spd spe', Careful: 'spd spa' };
const SP_MAX = 32;
const ITEMS_SHOWN = 4;
const RARE_ITEM = 0.02; // not worth a picture beside the likelier ones
const SPREADS_SHOWN = 2;
const COMMON_NATURE = 0.05; // rarer natures are only counted
const ITEM_ICONS = 'https://play.pokemonshowdown.com/sprites/itemicons-sheet.png?v1';

const percent = (share) => (share > 0 && share < 0.005 ? '<1%' : share < 1 && share >= 0.995 ? '>99%' : `${Math.round(share * 100)}%`);
const span = (className, textContent, ...more) => el('span', { className, textContent }, ...more);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// The nature and six cells; `cell(stat)` gives a cell's text and whether it is quiet (says nothing).
function strip(nature, cell) {
  const [up, down] = (NATURES[nature] ?? '').split(' ');
  return el('div', { className: 'sp-strip' },
    el('div', { className: 'sp-nature' }, span('sp-caption', 'Nature'), span('sp-value', nature)),
    ...STATS.map(([key, name]) => {
      const { text, quiet } = cell(key);
      const caption = span('sp-caption', name);
      if (key === up) caption.append(span('nature-up', ' ▲'), span('visually-hidden', ' raised by nature'));
      if (key === down) caption.append(span('nature-down', ' ▼'), span('visually-hidden', ' lowered by nature'));
      return el('div', { className: `sp-cell${quiet ? ' quiet' : ''}` }, caption, span('sp-value', text));
    }));
}
const row = (stripNode, share, small) => el('div', { className: 'sp-row' }, stripNode, el('div', { className: 'sp-share' }, share, small ? el('small', { textContent: small }) : null));
const spreadStrip = ({ nature, sp }) => strip(nature, (k) => ({ text: String(sp[k] ?? 0), quiet: !sp[k] }));
function range([low, high]) {
  if (low === 0 && high === SP_MAX) return { text: 'any', quiet: true };
  if (low === high) return { text: String(low) };
  if (high === SP_MAX) return { text: `${low}+` };
  return { text: low === 0 ? `≤${high}` : `${low}–${high}` };
}
const rangeRow = ({ nature, share, stats }, small) => row(strip(nature, (k) => range(stats[k])), share == null ? '' : percent(share), small);

function itemIcon({ name, share, seen, icon }, state) {
  const picture = span('item-icon', '');
  if (icon) { picture.style.backgroundImage = `url("${ITEM_ICONS}")`; picture.style.backgroundPosition = icon; } else picture.textContent = name.slice(0, 1);
  picture.setAttribute('role', 'img');
  picture.setAttribute('aria-label', name);
  const listed = !seen && state !== 'narrowed' && state !== 'none';
  return el('span', { className: `set-item${seen ? ' seen' : listed ? ' listed' : ''}`, title: name }, picture,
    seen ? span('pill good', 'seen') : span('', share === 1 && listed ? 'listed' : percent(share)));
}

const SIDES = { you: 'Near side', opp: 'Far side' };
const SAYS = {
  known: () => 'Pasted set',
  narrowed: (c) => `${c.fits} of ${c.total} sets fit`,
  none: (c) => `None of ${c.total} listed sets fit`,
  open: (c, brief) => brief ? `All ${plural(c.total, 'set')} fit` : `Not narrowed · all ${plural(c.total, 'set')} fit`,
  unread: () => 'Spread unknown',
  waiting: () => '',
};

// theirSets({ host, sprite, go }): sprite(species, info, side) gives a picture, go(step) moves the field.
export function theirSets({ host, sprite, go }) {
  // A broadcast has no side of yours: both players' cards, in the order the field has them.
  const cardsShown = () => data.sides?.flatMap((s) => s.cards.map((c) => ({ ...c, side: s.side }))) ?? data.cards;
  let key = null, data = null, error = null, selected = null, allSpreads = false, step = 0, pasting = false, draft = '';
  let drawn = null, about = null;

  async function load() {
    const asked = key;
    try {
      const got = await api(`/api/logs/${encodeURIComponent(about.id)}/review?game=${about.game}`);
      if (asked !== key) return;
      data = got; error = null;
    } catch (e) { if (asked !== key) return; error = e.message; }
    draw(true);
  }

  function show(next) {
    // Games read together show the same sets: going from one to the other keeps the cards as they are.
    if (data?.games?.includes(next.game) && about.id === next.id && about.rev === next.rev && about.game !== next.game) {
      about = next; step = next.step; drawn = key = `${next.id} ${next.rev} ${next.game}`;
      draw(true);
      return;
    }
    about = next; step = next.step;
    const nextKey = `${next.id} ${next.rev} ${next.game}`;
    if (nextKey !== key) { key = nextKey; data = error = selected = null; allSpreads = pasting = false; draft = ''; draw(true); load(); } else draw(false);
  }

  // Built again only when what it shows changed; a step only moves the mark on the readings.
  function draw(anew) {
    if (anew || drawn !== key) {
      const top = host.querySelector('.set-cards')?.scrollTop ?? 0;
      const typing = host.contains(document.activeElement) && document.activeElement.matches('textarea') ? document.activeElement : null;
      const caret = typing && [typing.selectionStart, typing.selectionEnd];
      host.replaceChildren(...build());
      drawn = key;
      const box = typing && host.querySelector('textarea');
      if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(...caret); }
      const cards = host.querySelector('.set-cards');
      if (cards) cards.scrollTop = top;
    }
    for (const b of host.querySelectorAll('[data-step]')) { if (Number(b.dataset.step) === step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); }
  }

  // An opened card that reaches below the list starts at the list's top. Scrolls the list, not the page.
  function reveal(node) {
    node.querySelector('.set-head').focus({ preventScroll: true });
    const list = host.querySelector('.set-cards'), a = node.getBoundingClientRect(), b = list.getBoundingClientRect();
    if (a.bottom > b.bottom || a.top < b.top) list.scrollTop += a.top - b.top - 4;
  }

  function build() {
    if (error) return [el('p', { className: 'supporting', textContent: error })];
    if (!data) return [el('p', { className: 'supporting', textContent: 'Checking their sets…' })];
    const parts = [];
    if (cardsShown().some((c) => c.spreads.length && c.state !== 'waiting')) parts.push(el('p', { className: 'sets-legend', textContent: data.broadcast ? `% = chance, by ladder usage${data.games ? ` · games ${data.gameNames[0]}–${data.gameNames.at(-1)} together` : ''}` : '% = chance, by ladder usage of the listed sets that still fit' }));
    const cards = cardsShown().map(card);
    if (data.broadcast) {
      let first = 0;
      const heads = data.sides.map((s) => { const at = first; first += s.cards.length; return [at, el('h4', { className: 'set-player', textContent: s.name ?? SIDES[s.side] })]; });
      for (const [at, head] of heads.reverse()) cards.splice(at, 0, head);
    }
    if (data.missing.length || pasting) cards.unshift(teamForm());
    else if (data.team && !data.broadcast) cards.push(el('button', { type: 'button', className: 'link', textContent: 'Change your team', onclick: () => { pasting = true; draw(true); host.querySelector('textarea')?.focus(); } }));
    for (const note of data.notes) cards.unshift(el('p', { className: 'sets-note', textContent: `Your ${note}` }));
    if (!cardsShown().length) cards.push(el('p', { className: 'supporting', textContent: data.broadcast ? 'No Pokémon was read in this game.' : 'No opposing Pokémon was read in this game.' }));
    parts.push(el('div', { className: 'set-cards' }, ...cards));
    return parts;
  }

  // Asks for your stat points, which every damage and Speed reading is worked out from.
  function teamForm() {
    const box = el('textarea', { rows: 5, placeholder: 'Paste your team (PokéCal or Showdown)', spellcheck: false, value: draft });
    box.addEventListener('input', () => { draft = box.value; });
    box.setAttribute('aria-label', 'Your team');
    const problem = el('p', { className: 'status-line', hidden: true });
    problem.setAttribute('role', 'alert');
    const send = el('button', { type: 'button', className: 'primary', textContent: 'Check their sets' });
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        await api(`/api/logs/${encodeURIComponent(about.id)}/team`, { method: 'POST', body: box.value });
        pasting = false; draft = '';
        await load();
      } catch (e) { problem.textContent = e.message; problem.hidden = false; } finally { send.disabled = false; }
    });
    const why = data.missing.length ? `Damage and Speed are worked out from your own sets. Not known: ${data.missing.join(', ')}.` : 'Damage and Speed are worked out from your own sets. A set pasted here replaces the one of the same Pokémon.';
    return el('div', { className: 'team-form' },
      el('h4', { textContent: data.missing.length ? 'Your stat points are needed' : 'Change your team' }),
      el('p', { className: 'supporting', textContent: why }), box, problem, send,
      data.missing.length ? el('p', { className: 'supporting', textContent: 'Next time, open your team’s two tabs in the game while recording and this is filled in for you.' })
        : el('button', { type: 'button', className: 'link', textContent: 'Cancel', onclick: () => { pasting = false; draft = ''; draw(true); } }));
  }

  function card(c, index) {
    const on = selected === index, brief = Boolean(data.broadcast) && !on, folded = !data.broadcast && selected != null && !on;
    const opens = c.state === 'narrowed' || c.state === 'none' || c.spreads.length > 1 || c.readings.some((r) => r.disputed);
    const picture = sprite(c.species, data.pokemon[c.species], c.side);
    const meta = SAYS[c.state](c, Boolean(data.broadcast));
    const head = el(opens ? 'button' : 'div', { className: 'set-head' }, picture,
      el('span', { className: 'set-name' }, el('strong', { textContent: c.species }),
        el('span', { className: 'set-meta' }, meta, c.unsure ? span('pill warning', 'unsure') : null)),
      c.state === 'waiting' ? span('pill warning', 'Waiting for your team')
        : el('span', { className: 'set-items' }, ...c.items.filter((i, n) => !n || i.share >= RARE_ITEM).slice(0, ITEMS_SHOWN).map((i) => itemIcon(i, c.state))));
    if (opens) {
      head.type = 'button';
      head.setAttribute('aria-expanded', String(on));
      head.addEventListener('click', () => { selected = on ? null : index; allSpreads = false; draw(true); reveal(host.querySelectorAll('.set-card')[index]); });
    }
    return el('article', { className: `set-card${on ? ' on' : ''}${folded ? ' folded' : ''}${brief ? ' brief' : ''}` }, head, ...(on ? details(c) : folded || brief ? [] : [summary(c)]));
  }

  // At rest: the likeliest listed spread, or what is possible when none of them fits.
  function summary(c) {
    if (c.state === 'narrowed') {
      const [first, ...rest] = c.spreads;
      return rest.length ? row(spreadStrip(first), percent(first.share), `+${rest.length} more`) : row(spreadStrip(first), 'only', 'listed one');
    }
    if (c.state !== 'none') return null;
    if (c.any?.length) return rangeRow(c.any[0], c.any.length > 1 ? `+${c.any.length - 1} more` : null);
    return el('p', { className: 'supporting', textContent: c.any ? (c.skipped ? 'Spreads nobody lists could not all be checked' : 'Only a spread nobody lists fits') : 'No legal spread fits: a reading may be wrong, or its ability is not the usual one' });
  }

  function details(c) {
    const out = [];
    const shown = allSpreads ? c.spreads : c.spreads.slice(0, SPREADS_SHOWN);
    for (const s of shown) out.push(row(spreadStrip(s), c.spreads.length === 1 ? 'only' : percent(s.share), c.spreads.length === 1 ? 'listed one' : null));
    const rest = c.spreads.slice(SPREADS_SHOWN);
    if (rest.length) {
      const more = el('button', { type: 'button', className: 'more-spreads' }, span('', allSpreads ? 'Fewer spreads ▴' : `${plural(rest.length, 'more spread')} ▾`), allSpreads ? null : span('', percent(rest.reduce((a, s) => a + s.share, 0))));
      more.addEventListener('click', () => { allSpreads = !allSpreads; draw(true); host.querySelector('.more-spreads')?.focus({ preventScroll: true }); });
      out.push(more);
    }
    if (c.any?.length) {
      const common = c.any.filter((n, i) => !i || (n.share ?? 0) >= COMMON_NATURE);
      const rare = c.any.length - common.length;
      out.push(el('div', { className: 'set-part' },
        el('h4', {}, span('', 'Any legal spread'), span('', c.crit ? 'only with an unread crit' : common[0].share == null ? 'natures nobody lists' : 'chance of the nature')),
        ...common.map((n) => rangeRow(n)),
        rare ? el('p', { className: 'sets-legend', textContent: `+${plural(rare, 'rarer nature')}` }) : null,
        c.skipped ? el('p', { className: 'sets-legend', textContent: `${plural(c.skipped, 'reading')} not used here` }) : null));
    } else if (c.state === 'none') out.push(summary(c));
    if (c.counted) {
      out.push(el('div', { className: 'set-part' },
        el('h4', {}, span('', `${c.readings.filter((r) => !r.aside).length} of ${plural(c.counted, 'reading')} narrowed it`), c.readings.length ? span('', 'sets that fit') : null),
        ...c.readings.map((r) => {
          const b = el('button', { type: 'button', className: 'reading' }, span('reading-turn', `${data.games ? `G${r.gameName} ` : ''}T${r.turn}`),
            el('span', { className: 'reading-text' }, r.text, el('small', {}, r.kind, r.disputed ? span('pill warning', 'disagrees with another reading') : r.unsure ? span('pill warning', r.aside ? 'HP unsure, not counted' : 'HP reading unsure') : r.aside ? span('pill warning', 'not counted') : null)),
            el('span', { className: 'reading-fits' }, String(r.fits), el('small', { textContent: `of ${r.total}` })));
          if (!r.game || r.game === about.game) b.dataset.step = r.step;
          b.addEventListener('click', () => { b.blur(); go(r.step, r.game); });
          return b;
        })));
    }
    return out;
  }

  return { show };
}
