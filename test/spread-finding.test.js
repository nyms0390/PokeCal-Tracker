// How the review settles one opposing Pokémon when your own sets are known: forms the log's name does not tell, the
// form on the field at each reading, a reading that goes with nothing, and how the sets that fit are weighed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { finalSpeed } from 'pokecal/src/engine/speed.js';
import { sideState } from 'pokecal/src/data/strategy-tools.js';
import { formatReview, formsOf, loadContext, opponentCandidates, reviewLog } from '../review.mjs';

const ctx = loadContext();
const POLITOED = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '', ...more });
const lead = (opp, n = 1, pct = 100) => event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: opp, hp: { pct } } } } });
const mine = (move) => event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move, targets: ['opp.left'] });
const theirs = (species, move) => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: ['you.left'] });
const hurt = (species, from, to, more = {}) => event({ type: 'hp', side: 'opp', slot: 'left', species, from, to, unit: 'pct', cause: 'move', ...more });
const review = (log, teamPaste = POLITOED) => reviewLog(ctx, log, { teamPaste });
const verdict = (log, species, teamPaste) => review(log, teamPaste).verdicts.find((v) => v.species === species);
const names = (forms) => forms.map((f) => f.name);

// Straight from the engine: the damage rolls of your Politoed's move on a set, alone on each side.
const politoed = sideState(ctx, null, { set: POLITOED });
function rolls(move, target) {
  const defender = { ...target, currentHpFraction: 1 };
  const r = calculateDamage({ attacker: politoed.pokemon, defender: defender.pokemon, move: ctx.moveLookup.get(move.toLowerCase().replace(/\W/g, '')), attackerState: politoed, defenderState: defender, field: createField({ format: 'doubles' }), critical: false, moveOptions: { singleTarget: true } });
  return { rolls: r.rolls, hp: r.defenderHp };
}
// What the game would show after a hit of `damage` from full HP.
const shown = (damage, hp) => Math.max(0, Math.round((hp - damage) / hp * 100));

test('a plain name stands for every form played in the game; a form\'s own name, and a Mega, for itself', () => {
  const of = (name) => names(formsOf(ctx, ctx.pokemonLookup.get(name)));
  assert.deepEqual(of('indeedee'), ['Indeedee-F', 'Indeedee']); // the more played one first
  assert.deepEqual(of('indeedeef'), ['Indeedee-F']);
  assert.deepEqual(of('floette'), ['Floette-Eternal']); // the plain one is not in the game
  assert.deepEqual(of('blastoise'), ['Blastoise']);
  assert.deepEqual(of('blastoisemega'), ['Blastoise-Mega']);
  assert.deepEqual(of('aegislash'), ['Aegislash']); // its Blade form is taken in battle, nobody brings it
});

test('a log that says Indeedee is tested as both forms, and the hits it took say which it is', () => {
  // The owner's match of 2026-12-24: the log had the male, it was the female, and no listed set was left.
  const female = opponentCandidates(ctx, 'Indeedee-F')[0];
  const { rolls: dealt, hp } = rolls('Hydro Pump', female.state);
  const to = shown(dealt[8], hp);
  const v = verdict([match(), lead('Indeedee'), mine('Hydro Pump'), hurt('Indeedee', 100, to)], 'Indeedee');
  assert.deepEqual([...new Set(v.candidates.map((c) => c.form))].sort(), ['Indeedee', 'Indeedee-F']);
  assert.ok(v.fitting.length > 0);
  assert.deepEqual([...new Set(v.fitting.map((c) => c.form))], ['Indeedee-F']);
  assert.equal(v.form, 'Indeedee-F');
  assert.deepEqual(names(v.forms), ['Indeedee-F']);
  assert.ok(v.fitting.some((c) => c.spread === female.spread && c.item === female.item));
  // The stat points any spread can have are those of the form the hits point to.
  assert.equal(v.search.form, 'Indeedee-F');
});

test('with nothing to tell the forms apart both stay, each by how much it is played', () => {
  const v = verdict([match(), lead('Indeedee'), mine('Protect'), theirs('Indeedee', 'Protect')], 'Indeedee');
  assert.equal(v.form, 'Indeedee');
  assert.deepEqual(names(v.forms), ['Indeedee-F', 'Indeedee']);
  const [f, m] = ['indeedeef', 'indeedee'].map((id) => ctx.pokemonLookup.get(id).champions.usageCount);
  assert.ok(Math.abs(v.forms[0].share - f / (f + m)) < 1e-9);
  assert.ok(Math.abs(v.forms.reduce((n, x) => n + x.share, 0) - 1) < 1e-9);
});

test('a form the log names, the open team sheet names, or the ability shown allows is the only one tested', () => {
  const forms = (log, species) => [...new Set(verdict(log, species).candidates.map((c) => c.form))];
  const turn = (name) => [lead(name), mine('Protect'), theirs(name, 'Protect')];
  assert.deepEqual(forms([match(), ...turn('Indeedee-F')], 'Indeedee-F'), ['Indeedee-F']);
  assert.deepEqual(forms([match({ oppSheet: 'Indeedee-F @ Psychic Seed\nAbility: Psychic Surge\nBold Nature\n- Follow Me' }), ...turn('Indeedee')], 'Indeedee'), ['Indeedee-F']);
  // Only the male has Inner Focus.
  assert.deepEqual(forms([match(), event({ type: 'reveal', side: 'opp', species: 'Indeedee', ability: 'Inner Focus' }), ...turn('Indeedee')], 'Indeedee'), ['Indeedee']);
});

test('an item a form showed is its item', () => {
  const v = verdict([match(), event({ type: 'reveal', side: 'opp', species: 'Indeedee-F', item: 'Rocky Helmet' }), lead('Indeedee-F'), mine('Protect'), theirs('Indeedee-F', 'Protect')], 'Indeedee-F');
  assert.deepEqual([...new Set(v.candidates.map((c) => c.item))], ['Rocky Helmet']);
});

test('a Pokémon is judged in the form it had when the reading was made, whatever name the line gives it', () => {
  // The log of 2026-12-24 named Staraptor-Mega in the hits of turn 1; it Mega Evolved in turn 2.
  const log = (name) => [match(), lead('Staraptor'), mine('Hydro Pump'), hurt(name, 100, 40),
    lead('Staraptor', 2, 40), event({ type: 'mega', side: 'opp', slot: 'left', species: 'Staraptor', form: 'Staraptor-Mega' }), mine('Water Gun'), hurt('Staraptor-Mega', 40, 30)];
  const ranges = (name) => verdict(log(name), 'Staraptor').checks.map((c) => c.fits[0].range);
  const [plain, early] = [ranges('Staraptor'), ranges('Staraptor-Mega')];
  assert.equal(plain.length, 2);
  assert.deepEqual(early, plain);
  // Without the Mega Evolution line the name is all there is to go by.
  const unread = (name) => verdict(log(name).filter((e) => e.type !== 'mega'), 'Staraptor').checks[0].fits[0].range;
  assert.notDeepEqual(unread('Staraptor-Mega'), unread('Staraptor'));
});

// Kingambit's most used listed set takes two Hydro Pumps as the engine says, a turn apart.
const kingambit = opponentCandidates(ctx, 'Kingambit')[0];
const pump = rolls('Hydro Pump', kingambit.state);
const after = shown(pump.rolls[8], pump.hp);
const twoPumps = [match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, after), lead('Kingambit', 2), mine('Hydro Pump'), hurt('Kingambit', 100, after)];

test('one reading that goes with nothing is named and left out; the rest still narrow the sets', () => {
  const clean = verdict(twoPumps, 'Kingambit');
  assert.ok(clean.fitting.length > 0 && clean.fitting.length < clean.total);
  assert.ok(clean.checks.every((c) => c.state === 'used'));
  // A third hit nothing explains: a Water Gun that takes 97%.
  const v = verdict([...twoPumps, lead('Kingambit', 3), mine('Water Gun'), hurt('Kingambit', 100, 3)], 'Kingambit');
  assert.deepEqual(v.checks.map((c) => c.state), ['used', 'used', 'aside']);
  assert.deepEqual(v.fitting.map((c) => c.id).sort(), clean.fitting.map((c) => c.id).sort());
  assert.deepEqual(v.search.natures, clean.search.natures);
  assert.equal(v.unlisted, false);
});

test('two readings that cannot both be right are both marked, and neither rules anything out', () => {
  // The same move on the same target at full HP, once for a little and once for most of it: either can be right.
  const v = verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, after), lead('Kingambit', 2), mine('Hydro Pump'), hurt('Kingambit', 100, 5)], 'Kingambit');
  assert.deepEqual(v.checks.map((c) => c.state), ['disputed', 'disputed']);
  assert.equal(v.fitting.length, v.total);
});

test('readings only a spread nobody lists explains are believed: no listed set fits, and the search says what does', () => {
  // Only an Assault Vest with nearly all points in HP and SpD takes this little.
  const v = verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 79)], 'Kingambit');
  assert.equal(v.unlisted, true);
  assert.equal(v.fitting.length, 0);
  assert.equal(v.checks[0].state, 'used');
  assert.ok(v.search.natures.length > 0);
});

test('an unsure reading that goes against the sure ones is set aside, not the sets', () => {
  const v = verdict([...twoPumps, lead('Kingambit', 3), mine('Water Gun'), hurt('Kingambit', 100, 3, { conf: 'unsure' })], 'Kingambit');
  assert.deepEqual(v.checks.map((c) => c.state), ['used', 'used', 'aside']);
  assert.ok(v.fitting.length > 0 && v.fitting.length < v.total);
});

test('the sets that fit are weighed by ladder use and by how often each reading comes out as it did', () => {
  const v = verdict(twoPumps, 'Kingambit');
  const index = new Map(v.candidates.map((c, i) => [c.id, i]));
  const odds = v.fitting.map((c) => v.candidates[index.get(c.id)].share * v.checks.reduce((p, check) => p * check.fits[index.get(c.id)].p, 1));
  const total = odds.reduce((a, b) => a + b, 0);
  v.fitting.forEach((c, k) => assert.ok(Math.abs(c.share - odds[k] / total) < 1e-9, c.id));
  // Not every set that fits explains the hits equally often, so this is more than ladder use.
  const chances = v.fitting.map((c) => v.checks[0].fits[index.get(c.id)].p);
  assert.ok(chances.every((p) => p > 0 && p <= 1));
  assert.ok(new Set(chances.map((p) => p.toFixed(4))).size > 1);
  assert.ok(Math.abs(v.fitting.reduce((n, c) => n + c.share, 0) - 1) < 1e-9);
  // The set the hits were made with is among them.
  assert.ok(v.fitting.some((c) => c.id === kingambit.id));
});

test('many good readings do not hide two bad ones, and three bad ones still leave the sets the good ones allow', () => {
  const good = (n) => Array.from({ length: n }, (_, i) => [lead('Kingambit', i + 1), mine('Hydro Pump'), hurt('Kingambit', 100, after)]).flat();
  const bad = (from, n) => Array.from({ length: n }, (_, i) => [lead('Kingambit', from + i), mine('Water Gun'), hurt('Kingambit', 100, 3)]).flat();
  const allowed = verdict(twoPumps, 'Kingambit').fitting.map((c) => c.id).sort();
  for (const [goods, bads] of [[5, 2], [9, 2], [2, 3]]) {
    const v = verdict([match(), ...good(goods), ...bad(goods + 1, bads)], 'Kingambit');
    assert.equal(v.unlisted, false, `${goods} good, ${bads} bad`);
    assert.deepEqual(v.fitting.map((c) => c.id).sort(), allowed, `${goods} good, ${bads} bad`);
    assert.deepEqual(v.checks.map((c) => c.state), [...Array(goods).fill('used'), ...Array(bads).fill('aside')]);
  }
});

test('an unsure reading never rules against a sure one, however many there are', () => {
  // The smallest and the largest Hydro Pump any listed Kingambit can take: no listed set explains both.
  const all = opponentCandidates(ctx, 'Kingambit').map((c) => rolls('Hydro Pump', c.state));
  const small = Math.max(...all.map((r) => shown(r.rolls[0], r.hp))), large = Math.min(...all.map((r) => shown(r.rolls[15], r.hp)));
  const alone = (to) => verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, to)], 'Kingambit').fitting.map((c) => c.id);
  const [bulky, frail] = [alone(small), alone(large)];
  assert.ok(bulky.length > 0 && frail.length > 0 && !bulky.some((id) => frail.includes(id)));
  // The small one read surely once, the large one unsurely three times: the sets go by the sure one.
  const unsure = [2, 3, 4].flatMap((n) => [lead('Kingambit', n), mine('Hydro Pump'), hurt('Kingambit', 100, large, { conf: 'unsure' })]);
  const v = verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, small), ...unsure], 'Kingambit');
  assert.deepEqual(v.checks.map((c) => c.state), ['used', 'aside', 'aside', 'aside']);
  assert.deepEqual(v.fitting.map((c) => c.id).sort(), [...bulky].sort());
});

test('what its own play says of its item is never the reading that is set aside', () => {
  // Every listed Diggersby holds a Choice Band; this one used two different moves, so it holds something nobody lists.
  const all = opponentCandidates(ctx, 'Diggersby');
  assert.ok(all.length > 0 && all.every((c) => /^Choice /.test(c.item)));
  const v = verdict([match(), lead('Diggersby'), mine('Protect'), theirs('Diggersby', 'Protect'), lead('Diggersby', 2), mine('Protect'), theirs('Diggersby', 'Earthquake')], 'Diggersby');
  const rule = v.checks.find((c) => c.rule === 'choice');
  assert.equal(rule.state, 'used');
  assert.equal(v.fitting.length, 0);
  assert.equal(v.unlisted, true);
  assert.equal(v.search, null); // an item nobody lists: nothing can be said of its stat points
  assert.doesNotMatch(formatReview(review([match(), lead('Diggersby'), mine('Protect'), theirs('Diggersby', 'Protect'), lead('Diggersby', 2), mine('Protect'), theirs('Diggersby', 'Earthquake')])), /but a legal spread does/);
});

test('an item rule stands against any number of other readings', () => {
  // Garchomp moves before a Jolly Weavile with full Speed on three turns, which only its Choice Scarf sets do, but
  // with two different moves, which no Choice item allows. The Speed readings give way, not the rule.
  const WEAVILE = 'Weavile @ Black Glasses\nAbility: Pressure\nSPs: 32 Atk / 32 Spe\nJolly Nature\n- Night Slash\n';
  const turn = (n, move) => [
    event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
    theirs('Garchomp', move), event({ type: 'move', side: 'you', slot: 'left', species: 'Weavile', move: 'Night Slash', targets: ['opp.left'] }),
  ];
  for (const moves of [['Earthquake', 'Rock Slide'], ['Earthquake', 'Rock Slide', 'Rock Slide'], ['Earthquake', 'Rock Slide', 'Earthquake', 'Rock Slide']]) {
    const v = verdict([match(), ...moves.flatMap((move, i) => turn(i + 1, move))], 'Garchomp', WEAVILE);
    const rules = v.checks.filter((c) => c.kind === 'item');
    assert.ok(rules.length > 0 && v.checks.some((c) => c.kind === 'speed'));
    assert.deepEqual(rules.map((c) => c.state), rules.map(() => 'used'), `${moves.length} turns`);
    assert.deepEqual(v.fitting.filter((c) => /^Choice /.test(c.item)), [], `${moves.length} turns`);
  }
});

test('a reading the search cannot work with proves no unlisted spread: a hit no listed set explains is set aside', () => {
  // Gyro Ball goes by both Speeds in steps, which the search over every spread does not follow.
  const gyro = (to) => verdict([match(), lead('Kingambit'), theirs('Kingambit', 'Gyro Ball'), event({ type: 'hp', side: 'you', slot: 'left', species: 'Politoed', from: 197, to, unit: 'hp', cause: 'move' })], 'Kingambit');
  for (const to of [5, 196]) {
    const v = gyro(to);
    assert.equal(v.checks[0].fits.filter((f) => f.ok).length, 0);
    assert.deepEqual([v.unlisted, v.checks[0].state, v.fitting.length], [false, 'aside', v.total], `to ${to}`);
  }
});

test('"misses" counts the readings a set does not explain', () => {
  const v = verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 79), lead('Kingambit', 2), mine('Hydro Pump'), hurt('Kingambit', 100, 79)], 'Kingambit');
  assert.equal(v.unlisted, true);
  assert.ok(v.best.every((c) => c.misses === 2));
});

test('on a broadcast a hit is worked out for each form by itself: Water on a Rotom says which Rotom it is', () => {
  // Rotom's four listed forms have the same stats and ability and take a Water move differently.
  const rotom = (to, move = 'Hydro Pump') => reviewLog(ctx, [
    event({ type: 'match', profile: 'broadcast-en', players: { you: 'A', opp: 'B' } }),
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { pct: 100 } } }, opp: { left: { species: 'Rotom', hp: { pct: 100 } } } } }),
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move, targets: ['opp.left'] }),
    event({ type: 'hp', side: 'opp', slot: 'left', species: 'Rotom', from: 100, to, unit: 'pct', cause: 'move' }),
  ]).verdicts.find((v) => v.species === 'Rotom');
  const formsLeft = (v) => [...new Set(v.fitting.map((c) => c.form))].sort();
  const all = [...new Set(rotom(60).candidates.map((c) => c.form))].sort();
  assert.deepEqual(all, ['Rotom-Frost', 'Rotom-Heat', 'Rotom-Mow', 'Rotom-Wash']);
  assert.ok(!formsLeft(rotom(60)).includes('Rotom-Heat')); // 40% is too little for the one that is weak to Water
  // 90% from a weak Water move is too much for the others, a critical hit on Rotom-Frost included.
  assert.deepEqual(formsLeft(rotom(10, 'Water Pulse')), ['Rotom-Heat']);
  assert.equal(rotom(10, 'Water Pulse').form, 'Rotom-Heat');
});

// A fixed sequence of numbers in [0, 1), so that every run tests the same matches.
function sequence(seed) {
  let x = seed;
  return () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; };
}

test('the set a match was played with is never ruled out, however the game rounds the HP it shows', () => {
  const next = sequence(20261225);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const species = ['Kingambit', 'Garchomp', 'Incineroar', 'Sneasler', 'Milotic', 'Rillaboom', 'Whimsicott', 'Torkoal', 'Dragonite', 'Gholdengo', 'Armarouge', 'Indeedee', 'Basculegion', 'Arcanine'];
  const moves = ['Hydro Pump', 'Ice Beam', 'Water Gun', 'Weather Ball', 'Hyper Voice'];
  const field = createField({ format: 'doubles' });
  let tested = 0;
  for (let trial = 0; trial < 60; trial++) {
    const name = pick(species);
    // The true set: any listed one of any form the name can stand for.
    const truth = pick(formsOf(ctx, ctx.pokemonLookup.get(name.toLowerCase())).flatMap((f) => opponentCandidates(ctx, f.name).map((c) => ({ ...c, form: f.name, entry: f }))));
    const round = pick([Math.round, Math.floor, Math.ceil]);
    const log = [match()];
    let hp = null, left = 100, myHp = 197;
    // What an item does to its holder's own HP is part of the game: a Life Orb takes a tenth for the damage dealt, and
    // a Sitrus Berry is eaten at half HP. Both are in the log as the game shows them.
    const max = calculateDamage({ attacker: politoed.pokemon, defender: truth.state.pokemon, move: ctx.moveLookup.get('watergun'), attackerState: politoed, defenderState: truth.state, field, critical: false, moveOptions: { singleTarget: true } }).defenderHp;
    let ate = false;
    hp = max;
    const shown = (points) => (points === 0 ? 0 : Math.max(1, Math.min(100, round(points / max * 100))));
    for (let turn = 1; turn <= 3 && left > 0 && myHp > 0; turn++) {
      log.push(event({ type: 'turn', n: turn, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: myHp, max: 197 } } }, opp: { left: { species: name, hp: { pct: left } } } } }));
      const move = pick(moves);
      // It answers with its most used attack, the same each turn (any item allows that), in the order their Speeds give.
      const answer = truth.entry.champions.usage.moves.map((m) => ctx.moveLookup.get(m.id)).find((m) => m && m.category !== 'Status' && m.basePower > 0 && !m.multihit && m.priority === 0);
      const [me, them] = [finalSpeed(politoed, field), finalSpeed(truth.state, field)];
      const answers = Boolean(answer && me !== them && !/quickclaw|custapberry/i.test(truth.state.item?.id ?? ''));
      const itsMove = () => {
        if (!answers || left === 0 || myHp === 0) return;
        const target = { ...politoed, currentHpFraction: myHp / 197 };
        const attacker = { ...truth.state, currentHpFraction: left / 100 };
        const back = calculateDamage({ attacker: attacker.pokemon, defender: target.pokemon, move: answer, attackerState: attacker, defenderState: target, field, critical: false, moveOptions: { singleTarget: true } });
        log.push(theirs(name, answer.name));
        if (!back.supported || !back.maxDamage) return;
        const mineNow = Math.max(0, myHp - pick(back.rolls));
        log.push(event({ type: 'hp', side: 'you', slot: 'left', species: 'Politoed', from: myHp, to: mineNow, unit: 'hp', cause: 'move' }));
        myHp = mineNow;
        if (truth.item === 'Life Orb') {
          hp = Math.max(0, hp - Math.max(1, Math.floor(max / 10)));
          log.push(event({ type: 'hp', side: 'opp', slot: 'left', species: name, from: left, to: shown(hp), unit: 'pct', cause: 'item', item: 'Life Orb' }));
          left = shown(hp);
        }
      };
      const myMove = () => {
        if (left === 0 || myHp === 0) return;
        const defender = { ...truth.state, currentHpFraction: left / 100 };
        const r = calculateDamage({ attacker: politoed.pokemon, defender: defender.pokemon, move: ctx.moveLookup.get(move.toLowerCase().replace(/\W/g, '')), attackerState: politoed, defenderState: defender, field, critical: false, moveOptions: { singleTarget: true } });
        if (!r.supported || !r.maxDamage) return;
        // The game keeps the HP in points; the log only ever sees the share it shows.
        hp = Math.max(0, hp - pick(r.rolls));
        log.push(mine(move), hurt(name, left, shown(hp)));
        left = shown(hp);
        if (truth.item === 'Sitrus Berry' && !ate && hp > 0 && hp * 2 <= max) {
          ate = true;
          hp = Math.min(max, hp + Math.floor(max / 4));
          log.push(event({ type: 'hp', side: 'opp', slot: 'left', species: name, from: left, to: shown(hp), unit: 'pct', cause: 'item', item: 'Sitrus Berry' }));
          left = shown(hp);
        }
      };
      for (const act of them > me ? [itsMove, myMove] : [myMove, itsMove]) act();
    }
    // Every other game is read without the lines that say an item did something, as a reader that missed them
    // leaves it: the HP numbers still show what happened, and nothing may be ruled out from a line that is not there.
    const v = verdict(trial % 2 ? log.filter((e) => !(e.type === 'hp' && e.cause === 'item')) : log, name);
    if (!v) continue;
    tested += 1;
    const said = `trial ${trial}: ${truth.form} ${truth.id}\n${v.checks.map((c) => `${c.text} [${c.state}]`).join('\n')}`;
    assert.ok(v.checks.every((c) => c.state === 'used'), said);
    assert.equal(v.unlisted, false, said);
    assert.ok(v.fitting.some((c) => c.form === truth.form && c.spread === truth.spread && c.item === truth.item), said);
    const nature = v.search?.natures.find((n) => n.name === truth.state.nature);
    if (v.search && v.search.form === truth.form) for (const [k, [low, high]] of Object.entries(nature?.stats ?? {})) assert.ok(low <= (truth.state.sp[k] ?? 0) && (truth.state.sp[k] ?? 0) <= high, `${k} ${low}–${high}\n${said}`);
  }
  assert.ok(tested >= 50, `${tested} matches tested`);
});

test('a form somebody chose is the only one tried, whatever the readings would point to', () => {
  const log = [match(), lead('Indeedee'), mine('Hydro Pump'), hurt('Indeedee', 100, 40)];
  const auto = verdict(log, 'Indeedee');
  assert.deepEqual(auto.choices, ['Indeedee-F', 'Indeedee']);
  assert.equal(auto.picked, null);
  assert.equal(auto.named, false);
  const of = (form) => reviewLog(ctx, log, { teamPaste: POLITOED, forms: { 'opp:Indeedee': form } }).verdicts.find((v) => v.species === 'Indeedee');
  for (const form of ['Indeedee', 'Indeedee-F']) {
    const v = of(form);
    assert.equal(v.form, form);
    assert.equal(v.picked, form);
    assert.deepEqual([...new Set(v.candidates.map((c) => c.form))], [form]);
    assert.equal(v.total, opponentCandidates(ctx, form).length);
    assert.deepEqual(v.choices, ['Indeedee-F', 'Indeedee']); // still there to choose from
  }
  // A name that is no form of it, or a choice for the other side, changes nothing.
  assert.equal(of('Rotom-Wash').total, auto.total);
  assert.equal(reviewLog(ctx, log, { teamPaste: POLITOED, forms: { 'you:Indeedee': 'Indeedee' } }).verdicts.find((v) => v.species === 'Indeedee').total, auto.total);
  // The choice stands against a name in the log too.
  const named = [match(), lead('Indeedee-F'), mine('Hydro Pump'), hurt('Indeedee-F', 100, 40)];
  const logged = reviewLog(ctx, named, { teamPaste: POLITOED }).verdicts[0];
  assert.equal(logged.named, true);
  assert.equal(logged.form, 'Indeedee-F');
  assert.equal(reviewLog(ctx, named, { teamPaste: POLITOED, forms: { 'opp:Indeedee': 'Indeedee' } }).verdicts[0].form, 'Indeedee');
  // A species with one form has nothing to choose.
  assert.deepEqual(verdict([match(), lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 40)], 'Kingambit').choices, []);
});
