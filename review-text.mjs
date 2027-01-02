// A review in words: the Markdown report.
import { spreadLabel } from './review-sets.mjs';
import { SP_MAX, STAT_KEYS } from './spread-search.mjs';

// What two Pokémon were seen to do in Speed order, besides moving.
export const SEEN = { mega: 'Mega Evolved', terrain: 'was healed by Grassy Terrain', leftovers: 'was healed by Leftovers', sand: 'was hurt by the sandstorm', burn: 'was hurt by its burn', poison: 'was hurt by poison' };
export const an = (name) => `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;

export function fmtRange([lo, hi], f) {
  const pct = f && !Number.isInteger(lo);
  return pct ? `${lo.toFixed(1)}–${hi.toFixed(1)}%` : `${lo}–${hi}`;
}

// ---------- Markdown ----------

// "item, ability and nature"
export const listed = (xs, word = 'and') => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}` : xs[0]);

// What its team leaves it without, in one line; '' when that is nothing it would have had.
function teamLine(v) {
  if (!v.team?.length) return '';
  return `One of each item on a team: ${v.team.map(({ item, by }) => `${item} is with ${listed(by, 'or')}`).join('; ')}.`;
}

// How a broadcast's side is named: its player, or where it stands on the screen.
export const sideName = (review, side) => review.match.players?.[side] ?? (side === 'you' ? 'the near side' : 'the far side');

// One reading of a broadcast in words.
function linkText(review, c) {
  const who = (t) => `${sideName(review, t.side)}'s ${t.species}`;
  const turn = `${review.games ? `G${review.games[c.game]} ` : ''}T${c.turn}`;
  const d = c.said;
  const text = c.kind === 'item' ? c.text
    : c.kind === 'speed' && d.seen ? `${who(d.first)} ${SEEN[d.seen]} before ${who(d.second)}${d.trickRoom ? ' in Trick Room' : ''}`
    : c.kind === 'speed' ? `${who(d.first)} (${d.moves[0]}) moved before ${who(d.second)} (${d.moves[1]})${d.trickRoom ? ' in Trick Room' : ''}`
    : `${who(d.by)}: ${d.move} did ${d.amount}% to ${who(d.to)} (${d.from}%→${d.left}%${d.ko ? ', KO' : ''}${d.crit ? ', crit' : ''})`;
  const why = c.unsure ? ' (HP reading unsure)' : '';
  return `${turn}: ${text}${why}${{ aside: ', set aside: it goes with no listed sets the other readings allow', disputed: ', disagrees with another reading: no listed sets explain both', skipped: ', not used: too much to work out' }[c.state] ?? ''}`;
}

function formatBroadcast(review) {
  const lines = [`# Match review: ${sideName(review, 'you')} and ${sideName(review, 'opp')}`, ''];
  if (review.games) lines.push(`Games ${review.games.join(', ')} of one match, read together: the sets stay the same.`, '');
  lines.push('Neither player\'s stat points are shown, so both sides are worked out together. % is the chance of a listed set, by ladder use, among those that explain the most readings.', '');
  if (review.verdicts.some((v) => v.checks.some((c) => ['aside', 'disputed'].includes(c.state)))) lines.push('No listed sets explain every reading: one may be misread, or a set is not a listed one. The readings it is about are marked below.', '');
  for (const side of ['you', 'opp']) {
    lines.push(`## Sets of ${sideName(review, side)}`, '');
    const mine = review.verdicts.filter((v) => v.side === side);
    if (!mine.length) lines.push('No Speed or damage readings to check.', '');
    for (const v of mine) {
      lines.push(`### ${v.species}${v.form === v.species ? '' : ` (${v.form})`}`, '');
      if (v.exact) { lines.push('Your pasted set.', ''); continue; }
      if (v.sheet.length) lines.push(`${listed(v.sheet)} from the open team sheet.`, '');
      lines.push(`${v.fitting.length} of ${v.total} listed sets fit. Most likely:`, '');
      for (const c of v.fitting.slice(0, 5)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%)`);
      const any = anySpread(v.search);
      if (any) lines.push('', any);
      if (teamLine(v)) lines.push('', teamLine(v));
      lines.push('', 'Based on:', '', ...v.checks.map((c) => `- ${linkText(review, c)}`), '');
    }
  }
  if (review.turnNotes.size) lines.push('## Not checked', '', ...[...review.turnNotes].flatMap(([turn, notes]) => notes.map((n) => `- ${turn}: ${n}`)), '');
  return lines.join('\n');
}

export function formatReview(review) {
  if (review.joint) return formatBroadcast(review);
  const lines = [];
  const { match } = review;
  lines.push(`# Match review${match.players?.opp ? ` vs ${match.players.opp}` : ''}`, '');
  if (match.video) lines.push(`Source: ${match.video}.`, '');
  if (review.unidentified?.length) {
    lines.push('## Not identified', '', 'Speed and damage were not checked for these:', '');
    for (const u of review.unidentified) {
      lines.push(`- ${u.side === 'you' ? 'your ' : "the opponent's "}${u.name} (${u.readings} ${u.readings === 1 ? 'reading' : 'readings'}): ${u.reason === 'form' ? 'the log does not say which of its Mega forms this is' : 'not a Pokémon name in the catalog'}`);
    }
    const mine = review.unidentified.find((u) => u.side === 'you' && u.reason === 'name');
    if (mine) lines.push('', `If one of yours is a nickname, give it in the team paste header as \`${mine.name} (Species) @ Item\` and pass \`--team\` when reading the recording and here.`);
    lines.push('');
  }
  if (review.readBlind?.length) {
    lines.push('## Read without the team', '', `The recording was read without knowing ${review.readBlind.map((r) => `${r.nickname} (${r.species})`).join(', ')}, so the log lacks lineups and HP for ${review.readBlind.length === 1 ? 'it' : 'them'}. Read it again with \`--team\` (\`run-track.mjs\` or \`parse.mjs\`) to have ${review.readBlind.length === 1 ? 'it' : 'them'} checked.`, '');
  }
  lines.push('## Opponent sets', '');
  if (!review.verdicts.length) lines.push('No Speed or damage readings to check.', '');
  for (const v of review.verdicts) {
    lines.push(`### ${v.species}${v.form === v.species ? '' : ` (${v.form})`}`, '');
    if (v.sheet?.length) {
      const named = listed(v.sheet);
      lines.push(`${named[0].toUpperCase()}${named.slice(1)} from the open team sheet; the sheet does not show stat points, so those are what is checked.`, '');
    }
    const counted = v.checks.filter((c) => !c.assumed).length;
    if (!counted) {
      lines.push('Every reading for this Pokémon depends on one of your sets, which are assumed, so nothing is ruled out. Pass `--team`.');
    } else if (v.fitting.length) {
      lines.push(`${v.fitting.length} of ${v.total} listed sets fit ${v.setAside ? 'every reading that is not set aside below' : 'everything seen'} (${Math.round(v.share * 100)}% of usage weight). Most likely, by ladder use and how often each reading comes out as it did:`, '');
      for (const c of v.fitting.slice(0, 5)) lines.push(`- ${v.forms.length > 1 ? `${c.form}, ` : ''}${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%${c.ncp ? `, NCP "${c.ncp}"` : ''}${c.crits ? ', needs a crit' : ''})`);
      if (v.unlistedItems?.length) lines.push(`- a spread nobody lists, with ${v.unlistedItems.map((i) => `${i.name} (${(i.share * 100).toFixed(1)}%)`).join(' or ')}`);
      if (v.forms.length > 1) lines.push('', `The log does not say which form it is: ${v.forms.map((f) => `${f.name} ${Math.round(f.share * 100)}%`).join(', ')}.`);
    } else {
      lines.push(`No listed set fits every reading${v.unlisted && v.search?.natures.length ? ', but a legal spread does: its set is not a listed one' : ''}. Closest:`, '');
      for (const c of v.best.slice(0, 3)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (misses ${c.misses})`);
    }
    if (teamLine(v)) lines.push('', teamLine(v));
    const ability = abilityLine(v);
    if (ability && counted) lines.push('', ability);
    const any = anySpread(v.search);
    if (any) lines.push('', any);
    if (v.listedShare != null && v.listedShare < 0.995 && counted) lines.push('', `The listed spreads are ${Math.round(v.listedShare * 100)}% of what the ladder plays for it; the rest is some other spread, which only "Any spread" covers.`);
    if (v.fitting.length && v.ruledOut.length) {
      lines.push('', `Ruled out: ${v.ruledOut.map((c) => `${spreadLabel(c.spread)} @ ${c.item} (${((c.prior ?? c.share) * 100).toFixed(1)}% of usage weight)`).join('; ')}.`);
    }
    lines.push('', 'Based on:', '');
    for (const c of v.checks) lines.push(`- T${c.turn}: ${c.text}${c.assumed ? ' (not counted: your set is assumed)' : ''}${SET_ASIDE[c.state] ?? ''}`);
    lines.push('');
  }
  lines.push('## Turn by turn', '');
  for (const [turn, notes] of [...review.turnNotes.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(`**Turn ${turn || 'lead'}**`, '');
    for (const n of notes) lines.push(`- ${n}`);
    lines.push('');
  }
  lines.push('## Your sets', '');
  for (const o of review.own) lines.push(`- ${o.species}: ${o.source}${o.screen ? ' from the in-game team sheet' : ''}${o.sheet?.length ? `; ${listed(o.sheet)} from the open team sheet` : ''}${o.note ? ` (${o.note})` : ''}`);
  if (review.own.some((o) => o.source !== 'paste')) {
    lines.push('', review.own.some((o) => o.sheet?.length)
      ? 'The open team sheet does not show stat points, so yours are assumed: they only match your HP, not your offence or Speed. Pass `--team <paste>` with the real spreads for exact results.'
      : 'Pass `--team <paste>` for exact results; assumed sets only match your HP, not your offence or Speed.');
  }
  lines.push('');
  return lines.join('\n');
}

// Why a reading of your own match was not counted.
const SET_ASIDE = {
  aside: ' (set aside: nothing that explains the other readings explains this one; it may be misread, or something happened that the log does not have)',
  disputed: ' (disagrees with another reading: nothing explains both, and nothing says which is wrong)',
};

const STAT_NAMES = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };

// The ability of a Pokémon that did not show it, in one line: what it can still be, and what the match ruled out.
function abilityLine(v) {
  if (!v.abilities) return '';
  const left = v.abilities.filter((a) => !a.out), out = v.abilities.filter((a) => a.out);
  const gone = out.length ? ` Ruled out: ${out.map((a) => a.name).join(', ')}.` : '';
  if (left.length === 1) return `Ability: ${left[0].name}.${gone}`;
  if (left.some((a) => a.share == null)) return out.length ? `Ability: ${listed(left.map((a) => a.name), 'or')}.${gone}` : '';
  const listedOnly = left.filter((a) => a.share === 0);
  const none = listedOnly.length ? ` No listed set with ${listed(listedOnly.map((a) => a.name), 'or')} fits.` : '';
  return `Ability, by ladder use and what was seen: ${left.filter((a) => a.share > 0).map((a) => `${a.name} ${a.share < 0.005 ? 'under 1' : Math.round(a.share * 100)}%`).join(', ')}.${none}${gone}`;
}

// What the search over every legal spread found, in one line; nothing when it narrows no stat.
function anySpread(search) {
  if (!search) return '';
  if (!search.natures.length) return 'No legal spread fits every reading either: one of them is misread, or its ability is not the usual one.';
  const said = search.natures.map(({ name, stats }) => {
    const narrowed = STAT_KEYS.filter((k) => stats[k][0] > 0 || stats[k][1] < SP_MAX);
    return narrowed.length ? `${name} with ${narrowed.map((k) => `${stats[k].join('–')} ${STAT_NAMES[k]}`).join(', ')}` : '';
  });
  if (!said.some(Boolean)) return '';
  const shown = search.natures.map((n, i) => said[i] || `${n.name} with anything`).slice(0, 3);
  const more = said.length - shown.length;
  return `Any spread: ${shown.join('; ')}${more ? `; ${more} more nature${more > 1 ? 's' : ''}` : ''}${search.crit ? ' (only with a critical hit that was not read)' : ''}.`;
}

