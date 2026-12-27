// The page's two languages: what is written in the code has a Chinese text, and the words come out right in both.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { englishOf, firstLocale, nameOf, onLocaleChange, setLocale, t, told, useNames } from '../ui/i18n.mjs';
import { MESSAGES } from '../ui/locales/zh-tw.mjs';
import { hpLabel, stepText } from '../ui/replay-text.mjs';
import { buildReplay, splitGames } from '../ui/replay-model.mjs';
import { FIELDS, STEP_NAME } from '../ui/log-edit.mjs';
import { screenText } from '../ui/screens.mjs';
import { createApp } from '../ui/server.mjs';
import { loadContext, reviewLog, splitMatches } from '../review.mjs';
import { reviewView } from '../ui/review-view.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const log = (name) => read(`fixtures/${name}/turn-log.jsonl`).trim().split('\n').map((l) => JSON.parse(l));

let names; // as /api/names gives them
before(async () => {
  const sessionsDir = mkdtempSync(join(tmpdir(), 'pokecal-lang-'));
  const server = createApp({ sessionsDir });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  names = await (await fetch(`http://127.0.0.1:${server.address().port}/api/names`)).json();
  useNames(names);
  await new Promise((res) => server.close(res));
  rmSync(sessionsDir, { recursive: true, force: true });
});
afterEach(() => setLocale('en'));

test('the first visit follows the browser, and a choice made before wins over it', () => {
  assert.equal(firstLocale(null, ['zh-TW', 'en']), 'zh-TW');
  assert.equal(firstLocale(null, ['en-GB', 'zh-Hant-HK']), 'zh-TW');
  assert.equal(firstLocale(null, ['zh-CN', 'en']), 'en');
  assert.equal(firstLocale('en', ['zh-TW']), 'en');
  assert.equal(firstLocale('nonsense', []), 'en');
});

test('names are shown in Chinese and saved in English', () => {
  setLocale('zh-TW');
  assert.equal(nameOf('pokemon', 'Golisopod-Mega'), '具甲武者（超級）');
  assert.equal(nameOf('type', 'Psychic'), '超能');
  assert.equal(nameOf('move', 'Psychic'), '精神強念');
  assert.equal(nameOf('nature', 'Adamant'), '固執');
  assert.equal(nameOf('pokemon', 'Nobody'), 'Nobody');
  assert.equal(englishOf('move', ' 守住 '), 'Protect');
  assert.equal(englishOf('move', 'Protect'), 'Protect');
  // The game's own form of a Mega's name.
  assert.equal(englishOf('pokemon', '超級具甲武者'), 'Golisopod-Mega');
  assert.equal(englishOf('pokemon', '超級噴火龍X'), 'Charizard-Mega-X');
});

test('names that come after a Chinese page was drawn have it drawn again', () => {
  const drawn = [];
  onLocaleChange(() => drawn.push(nameOf('pokemon', 'Pikachu')));
  useNames({});
  assert.deepEqual(drawn, [], 'an English page shows no Chinese name');
  setLocale('zh-TW');
  useNames(names);
  assert.deepEqual(drawn, ['Pikachu', '皮卡丘']);
});

test('no two names of a kind share a Chinese name, so a correction typed in Chinese is saved as the right one', () => {
  const list = (file) => JSON.parse(read(`node_modules/pokecal/public/${file}.json`));
  setLocale('zh-TW');
  for (const [kind, file] of [['pokemon', 'mcp-catalogs/pokemon'], ['move', 'web/moves'], ['item', 'web/items'], ['ability', 'web/abilities']]) {
    for (const { name } of list(file)) assert.equal(englishOf(kind, nameOf(kind, name)), name);
  }
});

// Strings in quotes right after t(, tn(…, say(, and both ends of a choice between two of them.
const STRING = String.raw`'((?:[^'\\]|\\.)*)'`;
function textsIn(source) {
  const out = [];
  source = source.replace(/^\s*\/\/.*$/gm, '');
  for (const call of source.matchAll(/\b(?:t|say|told|label|labelled)\((?=([^;]*))/g)) {
    // The call is looked at without being consumed, so that others in the same statement are found too.
    // The first argument only: up to a comma or bracket outside quotes.
    let depth = 0, quote = null, end = 0;
    for (const c of call[1]) {
      if (quote) { if (c === quote) quote = null; } else if (`'\``.includes(c)) quote = c;
      else if ('([{'.includes(c)) depth += 1; else if (')]}'.includes(c)) { if (!depth) break; depth -= 1; } else if (c === ',' && !depth) break;
      end += 1;
    }
    const first = call[1].slice(0, end);
    if (/^\s*'/.test(first)) out.push(new RegExp(`^\\s*${STRING}`).exec(first)[1]);
    for (const m of first.matchAll(new RegExp(`[?:] ${STRING}`, 'g'))) out.push(m[1]);
  }
  for (const m of source.matchAll(new RegExp(`\\btn\\([^']*${STRING}, ${STRING}`, 'g'))) out.push(m[1], m[2]);
  return out.filter((x) => /[a-z]/i.test(x)).map((x) => x.replace(/\\'/g, "'"));
}

test('every text of the pages has a Chinese one', () => {
  // Written by a script, which translates them itself.
  const SCRIPTED = /data-(intro|setup-title|live-start|title|live|live-stop-text|side-label="\w+"|panel="sets"|act="play")( |$)/;
  const missing = new Set(), seen = [];
  const check = (text, where) => { seen.push(text); if (!Object.hasOwn(MESSAGES, text)) missing.add(`${where}: ${text}`); };
  for (const file of readdirSync(new URL('../ui/public/', import.meta.url))) {
    const source = read(`ui/public/${file}`);
    if (file.endsWith('.js')) for (const text of textsIn(source)) check(text, file);
    if (!file.endsWith('.html')) continue;
    for (const m of source.matchAll(/<[^>]* data-t(?: [^>]*)?>([^<]+)</g)) check(m[1].trim(), file);
    for (const m of source.matchAll(/<[^>]* data-t-attr="([^"]+)"[^>]*>/g)) for (const a of m[1].split(' ')) check(new RegExp(` ${a}="([^"]+)"`).exec(m[0])[1], file);
    // Words that are in no marked element would stay English.
    const body = source.slice(source.indexOf('<body>')).replace(/<script.*?<\/script>|<option.*?<\/option>|<a class="brand".*?<\/a>/gs, '');
    for (const m of body.matchAll(/<([^>/][^>]*)>([^<]*[a-z]{2}[^<]*)</gi)) if (!/ data-t[ >]/.test(`${m[1]}>`) && !SCRIPTED.test(m[1]) && m[2].trim()) missing.add(`${file}, not marked: ${m[2].trim()}`);
    for (const m of body.matchAll(/<[^>]* aria-label="([^"]+)"[^>]*>/g)) if (!m[0].includes('data-t-attr')) missing.add(`${file}, not marked: ${m[1]}`);
  }
  for (const file of ['ui/screens.mjs', 'ui/replay-text.mjs', 'ui/team-view.mjs']) for (const text of textsIn(read(file))) check(text, file);
  for (const fields of Object.values(FIELDS)) for (const f of fields) check(f.label, 'FIELDS');
  for (const text of Object.values(STEP_NAME)) check(text, 'STEP_NAME');
  // The tables of words the pages keep beside their code: const NAME = { key: 'Word', … }.
  for (const file of ['replay.js', 'edit.js', 'their-sets.js']) {
    for (const table of read(`ui/public/${file}`).matchAll(/^const (?:STATUS|STAGE|SOURCE|OPTION_LABEL|STAT_LABEL|STATUS_LABEL|PLACE|SIDES) = (\{[^}]*\})/gm)) {
      for (const m of table[1].matchAll(new RegExp(`: ${STRING}`, 'g'))) check(m[1], file);
    }
  }
  assert.ok(seen.length > 250, `only ${seen.length} texts were found`);
  assert.deepEqual([...missing], []);
});

test('every sentence the server gives a person has a Chinese one', () => {
  setLocale('zh-TW');
  // Answers to requests the pages never make.
  const NOT_SHOWN = /^(Expected |Only the reader|This app only answers|Cross-site|Not found|Unknown kind of|A "7" line|A 7 step|A step of type)/;
  const missing = [];
  let n = 0;
  const check = (s) => { if (NOT_SHOWN.test(s)) return; n += 1; if (!/[一-鿿]/.test(told(s))) missing.push(s); };
  for (const file of ['server', 'jobs', 'sessions', 'locator', 'log-edit']) {
    for (const line of read(`ui/${file}.mjs`).split('\n').filter((l) => /(HttpError|EditError|unexplained|finish|fail)\(|bad\(field|reason = |hint|return 'No |not installed/.test(l) && !/^\s*(\/\/|import)/.test(l))) {
      const plain = line.replace(/\$\{[^{}]*\}/g, '7');
      for (const [, a, b] of plain.matchAll(/'((?:[^'\\]|\\.)+)'|`([^`]+)`/g)) {
        const s = (a ?? b).replace(/\\'/g, "'");
        if (!/ .*\.$/.test(s) || /\$\{/.test(s)) continue;
        check(/bad\(/.test(line) ? `Turn: ${s}` : s);
      }
    }
  }
  assert.ok(n > 45, `only ${n} sentences were found`);
  assert.deepEqual(missing, []);
});

test('a sentence of the server is translated with what it holds', () => {
  const hint = 'Text was read, but no move-choice screen was found. It was read as 16:9 (Switch), Broadcast, English, as asked. If the video shows another screen or language, read it again as 1.44:1 (iPad), Gameplay, 繁體中文 or 16:9 (Switch), Gameplay, 繁體中文.';
  assert.equal(told(hint), hint);
  setLocale('zh-TW');
  assert.equal(told(hint), '讀到了文字，但沒有找到選擇招式的畫面。依你的選擇以「16:9 (Switch)、賽事轉播、英文」讀取。如果影片是其他畫面或語言，請改以1.44:1 (iPad)、玩家畫面、繁體中文，或16:9 (Switch)、玩家畫面、繁體中文重新讀取。');
  assert.equal(told('The parser could not read this OCR file: it stopped with code 3.'), '無法解析這個 OCR 檔：程式已停止，代碼 3。');
  assert.equal(told('The reader stopped with code null. The terminal running the app shows its last output.'), '讀取程式已停止，代碼 null。執行程式的終端機會顯示它最後的輸出。');
  assert.equal(told('Moved before your Mr. Mime'), '比我方魔牆人偶先行動');
  assert.equal(told('The upload stopped: socket hang up. Try later'), '上傳中斷：socket hang up. Try later');
  assert.equal(told('From: needs a number from 0 to 100.'), '變化前：需要 0 到 100 之間的數字。');
  assert.equal(told('Took 45% from First Impression of your Golisopod-Mega (critical hit)'), '受到我方具甲武者（超級）的迎頭一擊，損失 45%（擊中要害）');
  // What another program said, and the game's own messages, stay as they are.
  assert.equal(told('Conversion failed! See x. No such device'), 'Conversion failed! See x. No such device');
  assert.equal(told('對手的一家鼠倒下了！ 上吧！'), '對手的一家鼠倒下了！ 上吧！');
});

test('the steps of a whole log read in Chinese, with no English left', () => {
  const lines = { en: [], 'zh-TW': [] };
  for (const locale of ['en', 'zh-TW']) {
    setLocale(locale);
    for (const name of ['floette-window2', 'ipad-ladder-1', 'live-1', 'live-2']) {
      for (const g of splitGames(log(name))) {
        for (const step of buildReplay(g.events, g.match).steps) {
          lines[locale].push(stepText(step));
          for (const side of Object.values(step.state.active)) for (const mon of Object.values(side)) if (mon) lines[locale].push(hpLabel(mon));
        }
      }
    }
  }
  assert.ok(lines.en.includes('Opposing Maushold used Follow Me'));
  assert.ok(lines['zh-TW'].includes('對手的一家鼠使出看我嘛'));
  assert.deepEqual([...new Set(lines['zh-TW'].filter((l) => /[a-z]{2}/i.test(l.replace(/\bHP\b/g, ''))))], []);
});

test('the readings of a review read in Chinese, with no English left', () => {
  const ctx = loadContext(), readings = [];
  setLocale('zh-TW');
  for (const [name, team] of [['ipad-ladder-1', 'Golisopod @ Golisopite\nAbility: Emergency Exit\nAdamant Nature\nSPs: 32 HP / 32 Atk / 2 Def\n- First Impression\n\nRillaboom @ Miracle Seed\nAbility: Grassy Surge\nAdamant Nature\nSPs: 32 HP / 32 Atk / 2 Spe\n- Grassy Glide\n\nPolitoed @ Sitrus Berry\nAbility: Drizzle\nCalm Nature\nSPs: 32 HP / 2 Def / 32 SpD\n- Weather Ball\n\nBasculegion @ Life Orb\nAbility: Adaptability\nAdamant Nature\nSPs: 2 HP / 32 Atk / 32 Spe\n- Wave Crash']]) {
    for (const events of splitMatches(log(name))) {
      const view = reviewView(ctx, reviewLog(ctx, events, { teamPaste: team }), events);
      for (const c of view.cards) for (const r of c.readings) readings.push([r.text, told(r.text), t(r.kind)]);
      for (const note of view.notes) readings.push([note, told(`Your ${note}`), '說明']);
    }
  }
  assert.ok(readings.length > 3, `only ${readings.length} readings`);
  assert.deepEqual(readings.filter(([, zh, kind]) => /[a-z]{2}/i.test(`${zh}${kind}`.replace(/\bHP\b/g, ''))), []);
});

test('what HP and counted turns say of an item reads in Chinese', () => {
  setLocale('zh-TW');
  // The sentences ui/review-view.mjs writes for these rules (test/item-rules-hp.test.js makes them from logs).
  const texts = ['Dealt damage with Iron Head and lost no HP', 'Left at 40% by Shadow Ball and gained no HP', 'Took Iron Head from your Kingambit, a contact move that cost it no HP', 'Its weather lasted 5 turns', 'Its terrain lasted 8 turns', 'Its screen lasted 5 turns'];
  assert.deepEqual(texts.map(told).filter((zh) => /[a-z]{2}/i.test(zh.replace(/\bHP\b/g, ''))), []);
  setLocale('en');
});

test("a broadcast's readings read in Chinese, whoever's card they are on", () => {
  const ctx = loadContext(), games = splitMatches(log('floette-window2'));
  const view = reviewView(ctx, reviewLog(ctx, games.at(-1)), games.at(-1));
  assert.equal(view.broadcast, true);
  const texts = view.sides.flatMap((s) => s.cards).flatMap((c) => c.readings.map((r) => r.text));
  assert.ok(texts.length > 0);
  setLocale('zh-TW');
  assert.deepEqual(texts.map(told).filter((x) => /[a-z]{2}|[’%] ?from/i.test(x)), []);
  assert.equal(told('Moved before Sneasler'), '比大狃拉先行動');
  assert.equal(told('Moved after Sneasler in Trick Room'), '在戲法空間中比大狃拉後行動');
  assert.equal(told('Close Combat did 45% to Incineroar (critical hit)'), '近身戰對熾焰咆哮虎造成 45% 傷害（擊中要害）');
  assert.equal(told('Close Combat knocked out Incineroar from 45%'), '近身戰擊倒剩下 45% 的熾焰咆哮虎');
  assert.equal(told('Knocked out from 45% by Sneasler’s Close Combat'), '剩下 45% 時被大狃拉的近身戰擊倒');
  assert.equal(told('Took 45% from Sneasler’s Close Combat'), '受到大狃拉的近身戰，損失 45%');
});

test('a screen is named in the language of the page', () => {
  const profiles = [{ name: 'broadcast-en', device: 'Switch', view: 'broadcast', language: 'en', aspect: 16 / 9 }];
  assert.equal(screenText(profiles, 'broadcast-en'), '16:9 (Switch), Broadcast, English');
  setLocale('zh-TW');
  assert.equal(screenText(profiles, 'broadcast-en'), '16:9 (Switch)、賽事轉播、英文');
});

test('a game is "第 2 場" in the battles list and stays "G2" beside a reading\'s turn', () => {
  setLocale('zh-TW');
  try {
    assert.equal(t('G{n}', { n: 2 }), '第 2 場');
    assert.equal(t('G{n}', { n: 2 }, 'reading'), 'G2');
  } finally { setLocale('en'); }
});
