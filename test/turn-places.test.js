// Who stands where, solved a turn at a time: the lines that were read, the screen that closes the turn and the HP
// plates are explained by one chain of events the game allows, and what nobody read is assumed where the chain needs
// it (docs/design.md, "Turn solver"). Built readings, through the parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Places } from '../game-state.mjs';
import { CAPS, COST, cuts, settle } from '../turn-solver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const line = (text) => [{ text, conf: 1, x: 0, y: 0 }];

// A battle as ocr.jsonl lines (the player's view: your HP is "cur/max", the opponent's a percentage).
function battle() {
  const rows = [];
  const add = (t, choose, regions) => rows.push({ t, choose, regions });
  const b = {
    choose(t, mons) {
      const regions = Object.fromEntries(Object.entries(mons).flatMap(([slot, [name, hp]]) => [[slot, line(name)], [`${slot}_hp`, line(hp)]]));
      add(t, true, regions); add(t + 0.25, true, regions);
    },
    say(t, msg) { add(t, false, { msg: line(msg) }); },
    plate(t, slot, name, ...hps) { hps.forEach((hp, i) => add(t + i / 4, false, { [slot]: line(name), [`${slot}_hp`]: line(hp) })); },
    log() {
      const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
      try {
        const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
        const all = [{ profile: 'player-zh' }, ...rows.sort((x, y) => x.t - y.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))];
        writeFileSync(input, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
        execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
        return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  b.say(1, '訓練家派出了風妖精和烈咬陸鯊！');
  b.say(4, '上吧！皮可西和熾焰咆哮虎！');
  b.choose(10, START);
  return b;
}
const START = { you_left: ['皮可西', '202/202'], you_right: ['熾焰咆哮虎', '170/170'], opp_left: ['風妖精', '100%'], opp_right: ['烈咬陸鯊', '100%'] };
// The changes of place in a log, in order: ['faint', side, slot, species, src] and [side, slot, out, in].
const changes = (log) => log.filter((e) => e.type === 'switch' || e.type === 'faint')
  .map((e) => (e.type === 'faint' ? ['faint', e.side, e.slot, e.species, e.src] : [e.side, e.slot, e.out, e.in]));

test('a faint whose line was never read: its HP had reached 0 and it is gone at the next screen', () => {
  const b = battle();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_right', '烈咬陸鯊', '100%', '40%', '0%', '0%');
  const { opp_right: gone, ...rest } = START;
  b.choose(40, rest);
  const log = b.log();
  assert.deepEqual(changes(log), [['faint', 'opp', 'right', 'Garchomp', 'inferred']]);
  const faint = log.find((e) => e.type === 'faint');
  assert.ok(faint.t > 20 && faint.t < 40, 'in the turn it happened in');
});

test('the last turn of a game, with no screen after it: a Pokémon read at 0 HP fainted', () => {
  const b = battle();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_right', '烈咬陸鯊', '100%', '40%', '0%', '0%');
  assert.deepEqual(changes(b.log()), [['faint', 'opp', 'right', 'Garchomp', 'inferred']]);
  const once = battle(); // a number seen once is one passing by
  once.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  once.plate(22, 'opp_right', '烈咬陸鯊', '100%', '40%', '0%');
  assert.deepEqual(changes(once.log()), []);
});

test('a switch whose lines were never read, its screen missed too, is no faint: the Pokémon is seen again later', () => {
  const b = battle();
  b.say(18, '對手的烈咬陸鯊使出了地震！'); // the turn is over, and the screen after it was not read
  b.say(30, '上吧！巨沼怪！'); // no call-back read; the next turn has begun
  b.say(34, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  b.say(46, '巨沼怪，回來！'); b.say(48, '上吧！皮可西！');
  b.choose(60, START);
  assert.deepEqual(changes(b.log()), [['you', 'left', 'Clefable', 'Swampert'], ['you', 'left', 'Swampert', 'Clefable']]);
});

test('a switch of which nothing was read, on a side whose partner moved: the newcomer acts in the next turn', () => {
  const b = battle();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, opp_left: ['大狃拉', '100%'] });
  b.say(50, '對手的大狃拉使出了近身戰！');
  b.choose(60, { ...START, opp_left: ['大狃拉', '100%'] });
  const log = b.log();
  assert.deepEqual(changes(log), [['opp', 'left', 'Whimsicott', 'Sneasler']]);
  assert.ok(log.find((e) => e.type === 'switch').t < 20, 'a switch comes before the moves of its turn');
  assert.equal(log.find((e) => e.move === 'Close Combat').slot, 'left');
});

test('a pivot move whose way back was not read, and the send-out neither', () => {
  const b = battle();
  b.say(18, '熾焰咆哮虎使出了急速折返！');
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_right: ['賽富豪', '100/162'] });
  b.choose(60, { ...START, you_right: ['熾焰咆哮虎', '170/170'] });
  const log = b.log();
  assert.deepEqual(changes(log).slice(0, 1), [['you', 'right', 'Incineroar', 'Gholdengo']]);
  const sw = log.find((e) => e.type === 'switch');
  assert.ok(sw.t > 18 && sw.t < 24, 'after the move that takes its user back, before the next line');
});

test('a Pokémon replaced after a faint while the other side also switched', () => {
  const b = battle();
  b.say(16, '訓練家換下了風妖精！'); b.say(18, '訓練家派出了大狃拉！');
  b.say(22, '對手的烈咬陸鯊使出了地震！');
  b.say(26, '皮可西倒下了！');
  b.say(32, '上吧！巨沼怪！');
  b.choose(40, { you_left: ['巨沼怪', '207/207'], you_right: ['熾焰咆哮虎', '90/170'], opp_left: ['大狃拉', '100%'], opp_right: ['烈咬陸鯊', '100%'] });
  assert.deepEqual(changes(b.log()), [['opp', 'left', 'Whimsicott', 'Sneasler'], ['faint', 'you', 'left', 'Clefable', 'ocr'], ['you', 'left', null, 'Swampert']]);
  const unread = battle(); // the same, with the other side's two lines not read
  unread.say(22, '對手的烈咬陸鯊使出了地震！');
  unread.say(26, '皮可西倒下了！');
  unread.say(32, '上吧！巨沼怪！');
  unread.choose(40, { you_left: ['巨沼怪', '207/207'], you_right: ['熾焰咆哮虎', '90/170'], opp_left: ['大狃拉', '100%'], opp_right: ['烈咬陸鯊', '100%'] });
  unread.choose(60, { you_left: ['巨沼怪', '207/207'], you_right: ['熾焰咆哮虎', '90/170'], opp_left: ['風妖精', '100%'], opp_right: ['烈咬陸鯊', '100%'] });
  assert.deepEqual(changes(unread.log()).slice(0, 3).sort(), [['opp', 'left', 'Whimsicott', 'Sneasler'], ['faint', 'you', 'left', 'Clefable', 'ocr'], ['you', 'left', null, 'Swampert']].sort());
});

test('a double knock-out: one faint line read, the other only on the plate, the two come in where the screen has them', () => {
  const b = battle();
  b.say(20, '對手的烈咬陸鯊使出了地震！');
  b.plate(22, 'you_right', '熾焰咆哮虎', '170/170', '60/170', '0/170', '0/170');
  b.say(24, '皮可西倒下了！');
  b.say(30, '上吧！巨沼怪！'); b.say(33, '上吧！賽富豪！');
  b.choose(40, { ...START, you_left: ['賽富豪', '162/162'], you_right: ['巨沼怪', '207/207'] });
  const got = changes(b.log());
  assert.deepEqual(got.filter((x) => x[0] === 'faint').sort(), [['faint', 'you', 'left', 'Clefable', 'ocr'], ['faint', 'you', 'right', 'Incineroar', 'inferred']]);
  assert.deepEqual(got.filter((x) => x[0] !== 'faint'), [['you', 'right', null, 'Swampert'], ['you', 'left', null, 'Gholdengo']]);
});

test('a weather set on entry is its setter\'s, however long the message took', () => {
  const b = battle();
  b.say(16, '訓練家換下了風妖精！'); b.say(18, '訓練家派出了大嘴鷗！');
  b.say(27, '開始下雨了！'); // the pop-up was not read
  b.choose(40, { ...START, opp_left: ['大嘴鷗', '100%'] });
  const log = b.log();
  assert.deepEqual(log.filter((e) => e.type === 'reveal').map((e) => [e.side, e.species, e.ability, e.conf]), [['opp', 'Pelipper', 'Drizzle', 'likely']]);
});

// ---------- the solver alone ----------
// One side's turn: A and B stand left and right; C and D are on the bench.
const side = (more = {}) => new Places({ left: 'A', right: 'B' }, { team: ['A', 'B'], ...more });
const said = (t, kind, name, more = {}) => ({ t, kind, name, takesBack: false, dragged: false, ...more });
const turnOf = (lines, end, more = {}) => ({ places: side(more.places), lines, moves: lines.filter((l) => l.kind === 'move').map((l) => l.t),
  faints: lines.filter((l) => l.kind === 'faint').map((l) => l.t), end, zero: (more.zero ?? []).map((name) => ({ name, reads: 2 })) });
const steps = (found) => found.steps.map((x) => [x.kind, x.name, x.slot, x.line == null ? 'assumed' : 'read']);

test('the game\'s rules for a side\'s two places', () => {
  const p = side();
  assert.equal(p.enter('A').length, 0, 'who stands there does not come in');
  assert.equal(p.enter('C').length, 0, 'nobody comes into a place that is taken');
  const [{ to: fell }] = p.faint('A');
  assert.deepEqual(fell.board(), { left: null, right: 'B' });
  assert.equal(fell.move('A').length, 0, 'a Pokémon that fainted does not move');
  assert.equal(fell.enter('A').length, 0, 'nor come in again');
  const [{ to: filled, slot }] = fell.enter('C');
  assert.equal(slot, 'left');
  assert.equal(filled.move('B').length, 0, 'a place a faint emptied is filled when the turn\'s moves are over');
  assert.equal(filled.newTurn()[0].to.move('B').length, 1);
  const [{ to: left }] = p.leave('A');
  assert.equal(left.enter('A').length, 0, 'a Pokémon does not come in for itself');
  assert.equal(left.fits({ left: null, right: 'B' }), false, 'a place left alive is filled before the next screen');
  assert.equal(p.leave('A')[0].to.enter('C')[0].to.move('C').length, 0, 'a Pokémon that came in this turn does not move in it');
  assert.equal(side({ seenLater: ['A'] }).faint('A').length, 0, 'who is seen later did not faint');
  assert.equal(p.fits(null, ['A']), false, 'who was read at 0 HP has fainted');
});

test('what nobody read is assumed where the screen needs it, each at its cost', () => {
  const gone = settle(turnOf([said(20, 'move', 'B')], { left: null, right: 'B' }));
  assert.deepEqual([steps(gone), gone.cost], [[['faint', 'A', 'left', 'assumed']], COST.UNSEEN_FAINT]);
  const changed = settle(turnOf([said(20, 'move', 'B')], { left: 'C', right: 'B' }));
  assert.deepEqual([steps(changed), changed.cost], [[['out', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'assumed']], COST.UNSEEN_OUT + COST.UNSEEN_IN]);
  const still = settle(turnOf([said(20, 'move', 'B')], { left: 'A', right: 'B' }));
  assert.deepEqual([steps(still), still.cost], [[], 0]);
  const zero = settle(turnOf([said(20, 'move', 'B')], null, { zero: ['A'] }));
  assert.deepEqual(steps(zero), [['faint', 'A', 'left', 'assumed']]);
});

test('a send-out after the turn\'s moves replaces a Pokémon that fainted, unless that one is seen later', () => {
  const lines = [said(20, 'move', 'B'), said(30, 'in', 'C')], end = { left: 'C', right: 'B' };
  assert.deepEqual(steps(settle(turnOf(lines, end))), [['faint', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'read']]);
  const later = settle(turnOf(lines, end, { places: { seenLater: ['A'] } }));
  assert.deepEqual(steps(later).filter((x) => x[0] !== 'screen'), [['out', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'read']]);
  assert.ok(steps(later).some((x) => x[0] === 'screen'), 'a choose screen was missed between the moves and the switch');
  assert.equal(later.cost, COST.UNSEEN_OUT + COST.MISSED_SCREEN);
});

test('a move that takes its user back is its way out', () => {
  const found = settle(turnOf([said(20, 'move', 'A', { takesBack: true }), said(24, 'in', 'C')], null));
  assert.deepEqual([steps(found), found.cost], [[['out', 'A', 'left', 'read'], ['in', 'C', 'left', 'read']], 0]);
});

test('two that come in after two faints stand where the screen shows them; with no screen their places stay open', () => {
  const lines = [said(20, 'faint', 'A'), said(21, 'faint', 'B'), said(24, 'in', 'C'), said(26, 'in', 'D')];
  const shown = settle(turnOf(lines, { left: 'D', right: 'C' }));
  assert.deepEqual(steps(shown).slice(2), [['in', 'C', 'right', 'read'], ['in', 'D', 'left', 'read']]);
  assert.equal(shown.open, false);
  const unseen = settle(turnOf(lines, null));
  assert.deepEqual(steps(unseen).slice(2), [['in', 'C', null, 'read'], ['in', 'D', null, 'read']]);
  assert.equal(unseen.open, true);
});

test('a line the game does not allow is left unexplained: a Pokémon that fainted does not move', () => {
  const found = settle(turnOf([said(20, 'faint', 'A'), said(24, 'move', 'A')], null));
  assert.equal(found.cost, COST.UNEXPLAINED_LINE);
  assert.equal(found.steps.filter((x) => x.kind === 'skip').length, 1);
});

test('a plate that names another Pokémon for one screen is doubted when the turn after speaks against it', () => {
  const turn = turnOf([said(20, 'move', 'B')], { left: 'C', right: 'B' });
  const after = { lines: [said(50, 'move', 'A')], moves: [50], faints: [], end: { left: 'A', right: 'B' }, zero: [] };
  const found = settle(turn, after);
  assert.deepEqual([steps(found), found.doubted], [[], ['left']]);
  const acts = { lines: [said(50, 'move', 'C')], moves: [50], faints: [], end: { left: 'C', right: 'B' }, zero: [] };
  assert.deepEqual(settle(turn, acts).doubted, [], 'the newcomer acts: the plate was right');
});

// ---------- a name read wrong is a cost, never a ban ----------
// A game in which the opponent brings four, with the plate of its left place at the turn-2 screen read as `plate`.
const fourCome = (plate) => {
  const b = battle();
  b.say(20, '皮可西使出了守住！');
  b.choose(40, { ...START, opp_left: [plate, '100%'] });
  b.say(50, '對手的風妖精使出了守住！');
  b.choose(70, START);
  b.say(80, '訓練家收回了風妖精！'); b.say(82, '訓練家派出了大嘴鷗！');
  b.choose(100, { ...START, opp_left: ['大嘴鷗', '100%'] });
  b.say(110, '訓練家收回了烈咬陸鯊！'); b.say(112, '訓練家派出了米立龍！');
  b.say(116, '對手的米立龍使出了守住！');
  b.choose(130, { ...START, opp_left: ['大嘴鷗', '100%'], opp_right: ['米立龍', '100%'] });
  const log = b.log();
  return { changes: changes(log), moves: log.filter((e) => e.type === 'move').map((e) => [e.side, e.slot, e.species]) };
};

test('a plate read as another Pokémon on one screen does not keep the side\'s fourth Pokémon from coming in', () => {
  const right = fourCome('風妖精'), wrong = fourCome('巨金怪');
  assert.deepEqual(right.changes, [['opp', 'left', 'Whimsicott', 'Pelipper'], ['opp', 'right', 'Garchomp', 'Tatsugiri']]);
  assert.deepEqual(wrong, right, 'the same lines as with the plate read right');
});

test('a name beyond the four a side brings can come in, at the cost of a name read wrong somewhere', () => {
  const full = new Places({ left: 'A', right: null }, { team: ['A', 'B', 'C', 'D'] });
  assert.deepEqual(full.enter('E').map((x) => [x.slot, x.beyond]), [['right', true]]);
  assert.deepEqual(full.enter('B').map((x) => [x.slot, x.beyond]), [['right', false]]);
  const found = settle({ places: full, lines: [said(20, 'in', 'E')], moves: [], faints: [], end: { left: 'A', right: 'E' }, zero: [] });
  assert.deepEqual([steps(found), found.cost], [[['in', 'E', 'right', 'read']], COST.BEYOND_TEAM]);
});

// ---------- the search never gives up where leaving lines out is allowed ----------
// Lines that go back and forth between two Pokémon on the field and two that are not: most have to be left out.
const muddle = (n) => {
  const names = ['A', 'B', 'C', 'D'], lines = Array.from({ length: n }, (_, i) => said(i, i % 3 === 0 ? 'move' : 'on', names[i % 4]));
  return { places: new Places({ left: 'A', right: 'B' }, { team: names }), lines, moves: lines.filter((l) => l.kind === 'move').map((l) => l.t), faints: [], end: null, zero: [] };
};

test('a turn whose lines can all be left out always has a chain, however many lines it has', () => {
  for (const n of [6, 8, 10, 12, 14, 24]) {
    const found = settle(muddle(n));
    assert.ok(found, `${n} lines`);
    assert.ok(found.cost <= muddle(n).lines.reduce((c, l) => c + (l.kind === 'on' ? COST.OFF_FIELD : COST.UNEXPLAINED_LINE), 0), `${n} lines: no dearer than leaving every line out`);
  }
});

test('where the limit on the search cuts it, the cheapest chain found by then is the answer, and the cut is counted', () => {
  const free = settle(muddle(10)), before = cuts.MOST_CHAINS, cap = CAPS.MOST_CHAINS;
  assert.equal(free.cut, false, 'ten lines are searched to the end');
  CAPS.MOST_CHAINS = 20;
  try {
    const cut = settle(muddle(10));
    assert.ok(cut && cut.cut, 'an answer, marked as cut');
    assert.ok(cut.cost >= free.cost);
    assert.ok(cuts.MOST_CHAINS > before, 'counted');
  } finally { CAPS.MOST_CHAINS = cap; }
});

test('two chains that differ only in how a place was left are not one: a way out in mid-turn is found beside a call-back', () => {
  // C comes in for A by a line read after a move, and A is seen later. A call-back nobody read is cheaper and gives
  // the same places, but no send-out follows it once moves were made: it must not hide the way out in mid-turn.
  const found = settle({ places: side({ seenLater: ['A'] }), lines: [said(30, 'in', 'C')], moves: [18], faints: [], end: { left: 'C', right: 'B' }, zero: [] });
  assert.deepEqual([steps(found), found.cost], [[['out', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'read']], COST.UNSEEN_TAKEN_OUT]);
  // One that had moved went back by its move.
  const moved = settle({ places: side({ seenLater: ['A'] }), lines: [said(18, 'move', 'A'), said(30, 'in', 'C')], moves: [18], faints: [], end: { left: 'C', right: 'B' }, zero: [] });
  assert.deepEqual([steps(moved), moved.cost], [[['out', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'read']], COST.UNSEEN_BACK]);
});

// ---------- each of these costs decides an answer ----------
test('a line about a Pokémon that is not on the field is left out sooner than switches are made up around it, and explained where the screen shows the Pokémon', () => {
  // C is named in a line, and the screen after it shows A and B as before: the name was read wrong (OFF_FIELD), for
  // two switches and a missed screen nobody read would be dearer.
  const misread = settle(turnOf([said(20, 'on', 'C')], { left: 'A', right: 'B' }));
  assert.deepEqual([steps(misread), misread.cost], [[['skip', 'C', null, 'read']], COST.OFF_FIELD]);
  // The screen shows C in A's place: it came in before the line, and the line is explained, not left out.
  const came = settle(turnOf([said(20, 'on', 'C')], { left: 'C', right: 'B' }));
  assert.deepEqual([steps(came), came.open], [[['out', 'A', 'left', 'assumed'], ['in', 'C', 'left', 'assumed']], false]);
});

test('a plate read as empty is a faint nobody read, unless the Pokémon acts in the turn after', () => {
  const turn = turnOf([said(20, 'move', 'B')], { left: null, right: 'B' });
  // The screen after that one did not show the place: nothing speaks against the empty plate, and A has fainted.
  const quiet = settle(turn, { lines: [], moves: [], faints: [], end: { left: undefined, right: 'B' }, zero: [] });
  assert.deepEqual([steps(quiet), quiet.doubted], [[['faint', 'A', 'left', 'assumed']], []]);
  // A moves in the turn after and stands there on the next screen: the plate was not read (PLATE_EMPTY).
  const acts = settle(turn, { lines: [said(50, 'move', 'A')], moves: [50], faints: [], end: { left: 'A', right: 'B' }, zero: [] });
  assert.deepEqual([steps(acts), acts.doubted], [[], ['left']]);
});

test('both Pokémon of a side moving twice is two turns with the screen between them missed, not two second moves', () => {
  const lines = [said(20, 'move', 'A'), said(22, 'move', 'B'), said(40, 'move', 'A'), said(42, 'move', 'B')];
  const found = settle(turnOf(lines, { left: 'A', right: 'B' }));
  assert.deepEqual([steps(found), found.cost], [[['screen', null, null, 'assumed']], COST.MISSED_SCREEN]);
  // One Pokémon made to move again by its partner's move (a second move, SECOND_MOVE) is dearer than that screen:
  // told apart only by what else the turn holds, so one more move by the same Pokémon is also read as a new turn.
  const again = settle(turnOf(lines.slice(0, 3), { left: 'A', right: 'B' }));
  assert.ok(again.cost <= COST.SECOND_MOVE);
});
