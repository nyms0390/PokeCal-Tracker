// What the Replay page's "Your team" panel shows of a game's team (the match line's yourTeam paste): per set its
// species, item, ability, nature, stat points and moves, and whether its stat points are exact. Pure; also served
// to the page.
//   teamView(text, { ownSheet }) -> { source: 'team-screen' | 'open-sheet' | 'preview' | null, exact, onSheet, sets: [...] }
// source says where the paste came from, by what it holds: stat points only come from your own team sheet in the
// game (own-team.mjs), abilities and natures without them from a broadcast's open team sheet (team-sheet.mjs),
// names and items alone from the team preview. A set from the team sheet without stat points lacks them because a
// field was not read: `missing` names the item or ability when that is what is absent (own-team.mjs leaves the
// stat points out when either is unsettled).
// A broadcast's open team sheet: natures and no stat points at all. (Your own team menu shows both on one tab.)
export const isOpenSheet = (text) => /^\w+ Nature\s*$/m.test(text ?? '') && !/^SPs:/m.test(text ?? '');
const field = (lines, re) => lines.map((l) => re.exec(l)?.[1]?.trim()).find(Boolean) ?? null;

export function teamView(text, { ownSheet = false } = {}) {
  const blocks = String(text ?? '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const sets = blocks.map((b) => {
    const [head, ...lines] = b.split('\n').map((l) => l.trim());
    const [name, item] = head.split(/\s+@\s+/);
    const plain = name.replace(/\s*\((M|F)\)\s*$/, ''); // a gender mark, not a nickname
    const nick = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(plain);
    const s = {
      species: (nick ? nick[2] : plain).trim(), nickname: nick ? nick[1] : null, item: item?.trim() || null,
      level: field(lines, /^Level:\s*(\d+)$/), ability: field(lines, /^Ability:\s*(.+)$/), nature: field(lines, /^(\w+) Nature$/), sps: field(lines, /^SPs:\s*(.+)$/),
      moves: lines.filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim()),
    };
    return { ...s, exact: !!s.sps };
  });
  const source = !sets.length ? null : sets.some((s) => s.sps) ? 'team-screen' : sets.some((s) => s.ability || s.nature) ? (ownSheet ? 'team-screen' : 'open-sheet') : 'preview';
  // Beside your sheet, a set without the Level line every sheet paste writes (own-team.mjs, team-sheet.mjs) is a team
  // preview line kept for a Pokémon the sheet left out (parse.mjs): not one of the sheet's sets. Its other fields
  // cannot tell: a sheet set leaves out each one its reads did not settle.
  for (const s of sets) {
    s.fromPreview = source === 'team-screen' && !s.level;
    s.missing = source === 'team-screen' && !s.exact && !s.fromPreview ? [!s.item && 'item', !s.ability && 'ability'].filter(Boolean) : [];
  }
  return { source, exact: sets.filter((s) => s.exact).length, onSheet: sets.filter((s) => !s.fromPreview).length, sets };
}
