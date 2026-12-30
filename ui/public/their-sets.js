// "Their sets" on the Battle page: which items and spreads of each opposing Pokémon fit what happened. The server works
// it out (ui/review-view.mjs); this file draws it. A set is drawn as PokéCal draws one: the nature line and six stat cells.
import { listOf, nameOf, t, tn, told } from './i18n.mjs';
import { api, el } from './shared.js';

const STATS = [['hp', 'HP'], ['atk', 'Atk'], ['def', 'Def'], ['spa', 'SpA'], ['spd', 'SpD'], ['spe', 'Spe']];
const NATURES = { Lonely: 'atk def', Brave: 'atk spe', Adamant: 'atk spa', Naughty: 'atk spd', Bold: 'def atk', Relaxed: 'def spe', Impish: 'def spa', Lax: 'def spd', Timid: 'spe atk', Hasty: 'spe def', Jolly: 'spe spa', Naive: 'spe spd', Modest: 'spa atk', Mild: 'spa def', Quiet: 'spa spe', Rash: 'spa spd', Calm: 'spd atk', Gentle: 'spd def', Sassy: 'spd spe', Careful: 'spd spa' };
const SP_MAX = 32;
const ITEMS_SHOWN = 4;
const RARE_ITEM = 0.02; // not worth a picture beside the likelier ones
const SPREADS_SHOWN = 2;
const COMMON_NATURE = 0.05; // rarer natures are only counted
export const ITEM_ICONS = 'https://play.pokemonshowdown.com/sprites/itemicons-sheet.png?v1';

const percent = (share) => (share > 0 && share < 0.005 ? '<1%' : share < 1 && share >= 0.995 ? '>99%' : `${Math.round(share * 100)}%`);
const span = (className, textContent, ...more) => el('span', { className, textContent }, ...more);

// The nature and six cells; `cell(stat)` gives a cell's text and whether it is quiet (says nothing).
function strip(nature, cell) {
  const [up, down] = (NATURES[nature] ?? '').split(' ');
  return el('div', { className: 'sp-strip' },
    el('div', { className: 'sp-nature' }, span('sp-caption', t('Nature')), span('sp-value', nameOf('nature', nature))),
    ...STATS.map(([key, name]) => {
      const { text, quiet } = cell(key);
      const caption = span('sp-caption', t(name));
      if (key === up) caption.append(span('nature-up', ' ▲'), span('visually-hidden', ` ${t('raised by nature')}`));
      if (key === down) caption.append(span('nature-down', ' ▼'), span('visually-hidden', ` ${t('lowered by nature')}`));
      return el('div', { className: `sp-cell${quiet ? ' quiet' : ''}` }, caption, span('sp-value', text));
    }));
}
const row = (stripNode, share, small) => el('div', { className: 'sp-row' }, stripNode, el('div', { className: 'sp-share' }, share, small ? el('small', { textContent: small }) : null));
const spreadStrip = ({ nature, sp }) => strip(nature, (k) => ({ text: String(sp[k] ?? 0), quiet: !sp[k] }));
function range([low, high]) {
  if (low === 0 && high === SP_MAX) return { text: t('any'), quiet: true };
  if (low === high) return { text: String(low) };
  if (high === SP_MAX) return { text: `${low}+` };
  return { text: low === 0 ? `≤${high}` : `${low}–${high}` };
}
const rangeRow = ({ nature, share, stats }, small) => row(strip(nature, (k) => range(stats[k])), share == null ? '' : percent(share), small);

function itemIcon({ name: english, share, seen, icon }, state) {
  const name = nameOf('item', english);
  const picture = span('item-icon', '');
  if (icon) { picture.style.backgroundImage = `url("${ITEM_ICONS}")`; picture.style.backgroundPosition = icon; } else picture.textContent = name.slice(0, 1);
  picture.setAttribute('role', 'img');
  picture.setAttribute('aria-label', name);
  const listed = !seen && state !== 'narrowed' && state !== 'none';
  return el('span', { className: `set-item${seen ? ' seen' : listed ? ' listed' : ''}`, title: name }, picture,
    seen ? span('pill good', t('seen')) : span('', share === 1 && listed ? t('listed') : percent(share)));
}

const SIDES = { you: 'Near side', opp: 'Far side' };
const SAYS = {
  known: () => t('Pasted set'),
  narrowed: (c) => t('{fits} of {total} sets fit', c),
  none: (c) => t('None of {total} listed sets fit', c),
  open: (c, brief) => brief ? tn(c.total, 'All {n} set fit', 'All {n} sets fit') : tn(c.total, 'Not narrowed · all {n} set fit', 'Not narrowed · all {n} sets fit'),
  unread: (c) => c.usual ? tn(c.total, '{n} listed set', '{n} listed sets') : t('Spread unknown'),
  waiting: () => '',
};

// theirSets({ host, sprite, go, changed }): sprite(species, info, side) gives a picture, go(step) moves the field,
// changed() is called when a team was pasted or a form chosen, which other numbers go by too.
// show({ id, rev, game, step, live }): rev names what is reviewed; it is asked for again when that changes. live: of a
// capture still running, where a turn that ends brings new numbers into the cards as they stand.
export function theirSets({ host, sprite, go, changed = () => {} }) {
  // A broadcast has no side of yours: both players' cards, in the order the field has them.
  const cardsShown = () => data.sides?.flatMap((s) => s.cards.map((c) => ({ ...c, side: s.side }))) ?? data.cards;
  const keyOf = (c) => `${c.side ?? 'opp'}:${c.species}`;
  let key = null, data = null, error = null, selected = null /* the opened card's key */, allSpreads = false, step = 0, pasting = false, draft = '', refused = null; // refused: why the pasted team was not taken
  let drawn = null, about = null, loaded = null; // loaded: the rev `data` was asked for

  async function load() {
    const asked = key, { rev } = about;
    try {
      const got = await api(`/api/logs/${encodeURIComponent(about.id)}/review?game=${about.game}`);
      if (asked !== key) return;
      data = got; error = null; loaded = rev;
    } catch (e) { if (asked !== key) return; error = e.message; }
    draw(true);
  }

  function show(next) {
    // Games read together show the same sets: going from one to the other keeps the cards as they are.
    if (data?.games?.includes(next.game) && about.id === next.id && loaded === next.rev && about.game !== next.game) {
      about = next; step = next.step; drawn = key = `${next.id} ${next.rev} ${next.game}`;
      draw(true);
      return;
    }
    // The cards stay while the next numbers are worked out: a turn or the capture ended, or a team is being typed, which
    // goes for every game of the capture.
    const goesOn = data && about.live && about.id === next.id && (about.game === next.game || data.games?.includes(next.game) || pasting);
    about = next; step = next.step;
    const nextKey = `${next.id} ${next.rev} ${next.game}`;
    if (nextKey !== key && goesOn) { key = drawn = nextKey; load(); } else if (nextKey !== key) { key = nextKey; data = error = selected = null; allSpreads = pasting = false; draft = ''; refused = null; draw(true); load(); } else draw(false);
  }

  // Built again only when what it shows changed; a step only moves the mark on the readings.
  function draw(anew) {
    if (anew || drawn !== key) {
      const top = host.querySelector('.set-cards')?.scrollTop ?? 0;
      const typing = host.contains(document.activeElement) && document.activeElement.matches('textarea') ? document.activeElement : null;
      const caret = typing && [typing.selectionStart, typing.selectionEnd];
      const opened = host.querySelector('.set-card.on'), at = opened?.offsetTop, focused = focusIn();
      host.replaceChildren(...build());
      drawn = key;
      const box = typing && host.querySelector('textarea');
      if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(...caret); }
      const cards = host.querySelector('.set-cards');
      const still = host.querySelector('.set-card.on');
      // The opened card stays where it is, also when others changed places above it.
      if (cards) cards.scrollTop = top + (opened && still?.dataset.card === opened.dataset.card ? still.offsetTop - at : 0);
      focused?.()?.focus({ preventScroll: true });
    }
    for (const b of host.querySelectorAll('[data-step]')) { if (Number(b.dataset.step) === step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); }
  }

  // The keyboard's place, found again in what is built anew: the same button of the same card, or of the team's form.
  function focusIn() {
    const node = document.activeElement, on = host.contains(node) && node.closest('.set-card, .team-form');
    if (!on) return null;
    const card = on.dataset.card, nth = [...on.querySelectorAll('button, select')].indexOf(node), { className } = node;
    return () => { const again = [...host.querySelectorAll('.set-card, .team-form')].find((c) => c.dataset.card === card)?.querySelectorAll('button, select')[nth]; return again?.className === className ? again : null; };
  }

  // An opened card that reaches below the list starts at the list's top. Scrolls the list, not the page.
  function reveal(node) {
    node.querySelector('button.set-head, .set-title')?.focus({ preventScroll: true });
    const list = host.querySelector('.set-cards'), a = node.getBoundingClientRect(), b = list.getBoundingClientRect();
    if (a.bottom > b.bottom || a.top < b.top) list.scrollTop += a.top - b.top - 4;
  }

  function build() {
    if (error) return [el('p', { className: 'supporting', textContent: told(error) })];
    if (!data) return [el('p', { className: 'supporting', textContent: t('Checking their sets…') })];
    const parts = [], { after } = data;
    const usage = cardsShown().some((c) => c.usual) ? el('p', { className: 'sets-legend usage-key' }, span('pill', t('usage')), ' ', t('ladder usage only: nothing read yet')) : null;
    if (cardsShown().some((c) => c.spreads.length && c.state !== 'waiting' && !c.usual)) parts.push(el('p', { className: 'sets-legend', textContent: !data.broadcast ? t('% = chance, by ladder usage and how often each hit rolls the damage seen') : `${t('% = chance, by ladder usage')}${data.games ? ` · ${t('games {first}–{last} together', { first: data.gameNames[0], last: data.gameNames.at(-1) })}` : ''}` }));
    if (after) {
      if (!parts.length) parts.push(el('p', { className: 'sets-legend' }));
      const upTo = el('strong', { textContent: after.game == null ? t('After turn {n}', { n: after.turn }) : t('After turn {n} of game {g}', { n: after.turn, g: after.game }) });
      parts[0].prepend(upTo, ...(parts[0].textContent ? [' · '] : []));
    }
    const cards = cardsShown().map(card);
    if (data.broadcast) {
      let first = 0;
      const heads = data.sides.map((s) => { const at = first; first += s.cards.length; return [at, el('h4', { className: 'set-player', textContent: s.name ?? t(SIDES[s.side]) })]; });
      for (const [at, head] of heads.reverse()) cards.splice(at, 0, head);
    }
    // Asked for in one line, so the cards stay in view; the box opens when it is wanted.
    if (pasting) cards.unshift(teamForm());
    else if (data.missing.length) cards.unshift(el('div', { className: 'team-ask' }, el('span', {}, el('strong', { textContent: t('Your stat points are needed') }), ' ', t('Not known: {names}.', { names: listOf(data.missing.map((x) => nameOf('pokemon', x))) })),
      el('button', { type: 'button', textContent: t('Paste team'), onclick: () => { pasting = true; draw(true); host.querySelector('textarea')?.focus(); } })));
    else if (data.team && !data.broadcast) cards.push(el('button', { type: 'button', className: 'link', textContent: t('Change your team'), onclick: () => { pasting = true; draw(true); host.querySelector('textarea')?.focus(); } }));
    for (const note of data.notes) cards.unshift(el('p', { className: 'sets-note', textContent: told(`Your ${note}`) }));
    if (!cardsShown().length) cards.push(el('p', { className: 'supporting', textContent: t(data.broadcast ? 'No Pokémon was read in this game.' : 'No opposing Pokémon was read in this game.') }));
    if (usage) parts.push(usage);
    parts.push(el('div', { className: 'set-cards' }, ...cards));
    return parts;
  }

  // Asks for your stat points, which every damage and Speed reading is worked out from.
  function teamForm() {
    const box = el('textarea', { rows: 5, placeholder: t('Paste your team (PokéCal or Showdown)'), spellcheck: false, value: draft });
    box.addEventListener('input', () => { draft = box.value; });
    box.setAttribute('aria-label', t('Your team'));
    const problem = el('p', { className: 'status-line', hidden: !refused, textContent: told(refused) });
    problem.setAttribute('role', 'alert');
    const send = el('button', { type: 'button', className: 'primary', textContent: t('Check their sets') });
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        await api(`/api/logs/${encodeURIComponent(about.id)}/team`, { method: 'POST', body: box.value });
        pasting = false; draft = ''; refused = null;
        changed();
        await load();
      } catch (e) { // the form may have been built anew meanwhile
        refused = e.message;
        draw(true);
        host.querySelector('textarea')?.focus({ preventScroll: true });
      }
    });
    const why = data.missing.length ? t('Damage and Speed are worked out from your own sets. Not known: {names}.', { names: listOf(data.missing.map((x) => nameOf('pokemon', x))) }) : t('Damage and Speed are worked out from your own sets. A set pasted here replaces the one of the same Pokémon.');
    return el('div', { className: 'team-form' },
      el('h4', { textContent: t(data.missing.length ? 'Your stat points are needed' : 'Change your team') }),
      el('p', { className: 'supporting', textContent: why }), box, problem, send,
      data.missing.length ? el('p', { className: 'supporting', textContent: t('Next time, open your team’s two tabs in the game while recording and this is filled in for you.') }) : null,
      el('button', { type: 'button', className: 'link', textContent: t('Cancel'), onclick: () => { pasting = false; draft = ''; refused = null; draw(true); } }));
  }

  function card(c) {
    const id = keyOf(c), on = selected === id, brief = Boolean(data.broadcast) && !on, folded = !data.broadcast && !on && cardsShown().some((x) => keyOf(x) === selected);
    const opens = on || c.usual || c.state === 'narrowed' || c.state === 'none' || c.spreads.length > 1 || c.readings.some((r) => r.disputed);
    const choose = c.forms.length > 1;
    // Only a card with a chooser goes by the form: the others keep the name they always had.
    const shownAs = choose ? c.form : c.species;
    const picture = sprite(shownAs, data.pokemon[shownAs] ?? data.pokemon[c.species], c.side);
    const meta = SAYS[c.state](c, Boolean(data.broadcast));
    // Its name does not tell its form: the title is the form the readings point to, marked unsure until somebody
    // chooses it. A card with a chooser cannot be one button, so its title is the button that opens it.
    const toggle = () => { selected = on ? null : id; allSpreads = false; draw(true); reveal([...host.querySelectorAll('.set-card')].find((x) => x.dataset.card === id)); };
    const name = el('strong', { textContent: nameOf('pokemon', shownAs) });
    let title = name;
    if (choose) {
      const pick = el('select', { className: 'form-pick' },
        el('option', { value: '', textContent: t('Auto · from the readings'), selected: !c.picked }),
        ...c.forms.map((f) => el('option', { value: f, textContent: nameOf('pokemon', f), selected: c.picked === f })));
      pick.dataset.form = `${c.side ?? 'opp'}:${c.base}`;
      pick.setAttribute('aria-label', t('Form of {name}', { name: nameOf('pokemon', c.base) }));
      pick.addEventListener('click', (e) => e.stopPropagation());
      pick.addEventListener('change', async () => {
        pick.disabled = true;
        try { await api(`/api/logs/${encodeURIComponent(about.id)}/form`, { method: 'POST', body: JSON.stringify({ game: about.game, side: c.side ?? 'opp', species: c.base, form: pick.value || null }) }); selected = null; changed(); await load(); } catch (e) { error = e.message; draw(true); }
        // The cards were built anew: the keyboard stays on this chooser.
        [...host.querySelectorAll('select.form-pick')].find((x) => x.dataset.form === pick.dataset.form)?.focus({ preventScroll: true });
      });
      const opener = opens ? el('button', { type: 'button', className: 'set-title' }, name) : name;
      if (opens) { opener.setAttribute('aria-expanded', String(on)); opener.addEventListener('click', (e) => { e.stopPropagation(); toggle(); }); }
      title = el('span', { className: 'set-title-row' }, opener, pick, c.formUnsure ? span('pill warning', t('unsure')) : null);
    }
    const whole = opens && !choose;
    const head = el(whole ? 'button' : 'div', { className: `set-head${choose ? ' pick' : ''}${opens && choose ? ' opens' : ''}` }, picture,
      el('span', { className: 'set-name' }, title,
        // One "unsure" a card: beside the name it is about the form, here about the readings.
        el('span', { className: 'set-meta' }, c.usual ? span('pill', t('usage')) : null, meta, c.changed ? span('pill good', t('new')) : null, c.unsure && !(choose && c.formUnsure) ? span('pill warning', t('unsure')) : null)),
      c.state === 'waiting' ? span('pill warning', t('Waiting for your team'))
        : el('span', { className: 'set-items' }, ...c.items.filter((i, n) => !n || i.share >= RARE_ITEM).slice(0, ITEMS_SHOWN).map((i) => itemIcon(i, c.state))));
    if (whole) { head.type = 'button'; head.setAttribute('aria-expanded', String(on)); }
    if (opens) head.addEventListener('click', toggle);
    const node = el('article', { className: `set-card${c.usual ? ' usual' : ''}${on ? ' on' : ''}${folded ? ' folded' : ''}${brief ? ' brief' : ''}` }, head, ...(on ? details(c) : folded || brief ? [] : [summary(c)]));
    node.dataset.card = id;
    return node;
  }

  // At rest: the likeliest listed spread, or what is possible when none of them fits.
  function summary(c) {
    if (c.state === 'narrowed') {
      const [first, ...rest] = c.spreads;
      return rest.length ? row(spreadStrip(first), percent(first.share), t('+{n} more', { n: rest.length })) : row(spreadStrip(first), t('only'), t('listed one'));
    }
    if (c.state !== 'none') return null;
    if (c.any?.length) return rangeRow(c.any[0], c.any.length > 1 ? t('+{n} more', { n: c.any.length - 1 }) : null);
    return el('p', { className: 'supporting', textContent: t(c.any ? (c.skipped ? 'Spreads nobody lists could not all be checked' : 'Only a spread nobody lists fits') : 'No legal spread fits: a reading may be wrong, or its ability is not the usual one') });
  }

  function details(c) {
    const out = [];
    const shown = allSpreads ? c.spreads : c.spreads.slice(0, SPREADS_SHOWN);
    for (const s of shown) out.push(row(spreadStrip(s), c.spreads.length === 1 ? t('only') : percent(s.share), c.spreads.length === 1 ? t('listed one') : null));
    const rest = c.spreads.slice(SPREADS_SHOWN);
    // Nothing read: the rows are what the ladder uses, said once above the column of shares.
    if (c.usual && shown.length) out.unshift(el('h4', { className: 'usual-head' }, span('', t('Most used spreads')), span('', t('ladder usage'))));
    if (rest.length) {
      const more = el('button', { type: 'button', className: 'more-spreads' }, span('', allSpreads ? t('Fewer spreads ▴') : tn(rest.length, '{n} more spread ▾', '{n} more spreads ▾')), allSpreads ? null : span('', percent(rest.reduce((a, s) => a + s.share, 0))));
      more.addEventListener('click', () => { allSpreads = !allSpreads; draw(true); host.querySelector('.more-spreads')?.focus({ preventScroll: true }); });
      out.push(more);
    }
    if (c.any?.length) {
      const common = c.any.filter((n, i) => !i || (n.share ?? 0) >= COMMON_NATURE);
      const rare = c.any.length - common.length;
      out.push(el('div', { className: 'set-part' },
        el('h4', {}, span('', t('Any legal spread')), span('', t(c.crit ? 'only with an unread crit' : common[0].share == null ? 'natures nobody lists' : 'chance of the nature'))),
        ...common.map((n) => rangeRow(n)),
        rare ? el('p', { className: 'sets-legend', textContent: tn(rare, '+{n} rarer nature', '+{n} rarer natures') }) : null,
        c.skipped ? el('p', { className: 'sets-legend', textContent: tn(c.skipped, '{n} reading not used here', '{n} readings not used here') }) : null));
    } else if (c.state === 'none') out.push(summary(c));
    if (c.counted) {
      out.push(el('div', { className: 'set-part' },
        el('h4', {}, span('', tn(c.counted, '{some} of {n} reading narrowed it', '{some} of {n} readings narrowed it', { some: c.readings.filter((r) => !r.aside).length })), c.readings.length ? span('', t('sets that fit')) : null),
        ...c.readings.map((r) => {
          const b = el('button', { type: 'button', className: 'reading' }, span('reading-turn', `${data.games ? `${t('G{n}', { n: r.gameName }, 'reading')} ` : ''}${t('T{n}', { n: r.turn })}`),
            el('span', { className: 'reading-text' }, told(r.text), el('small', {}, t(r.kind), r.shownAs ? span('pill', t('as {name}', { name: nameOf('pokemon', r.shownAs) })) : null, r.disputed ? span('pill warning', t('disagrees with another reading')) : r.unsure ? span('pill warning', t(r.aside ? 'HP unsure, not counted' : 'HP reading unsure')) : r.aside ? span('pill warning', t('not counted')) : null)),
            el('span', { className: 'reading-fits' }, String(r.fits), el('small', { textContent: t('of {total}', r) })));
          if (!r.game || r.game === about.game) b.dataset.step = r.step;
          b.addEventListener('click', () => { b.blur(); go(r.step, r.game); });
          return b;
        })));
    }
    return out;
  }

  return { show, relabel: () => { if (about) draw(true); } };
}
