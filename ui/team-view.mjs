// What the Replay page's "Your team" panel shows of a game's team (the match line's yourTeam paste): per set its
// species, item, ability, nature, stat points and moves, and whether its stat points are exact. Pure; also served
// to the page.
//   teamView(text, { ownSheet }) -> { source: 'team-screen' | 'open-sheet' | 'preview' | null, exact, sets: [...] }
// source says where the paste came from, by what it holds: stat points only come from your own team sheet in the
// game (own-team.mjs), abilities and natures without them from a broadcast's open team sheet (team-sheet.mjs),
// names and items alone from the team preview. A set from the team sheet without stat points lacks them because a
// field was not read: `missing` names the item or ability when that is what is absent (own-team.mjs leaves the
// stat points out when either is unsettled).
const field = (lines, re) => lines.map((l) => re.exec(l)?.[1]?.trim()).find(Boolean) ?? null;

export function teamView(text, { ownSheet = false } = {}) {
  const blocks = String(text ?? '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const sets = blocks.map((b) => {
    const [head, ...lines] = b.split('\n').map((l) => l.trim());
    const [name, item] = head.split(/\s+@\s+/);
    const nick = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(name);
    const s = {
      species: (nick ? nick[2] : name).trim(), nickname: nick ? nick[1] : null, item: item?.trim() || null,
      ability: field(lines, /^Ability:\s*(.+)$/), nature: field(lines, /^(\w+) Nature$/), sps: field(lines, /^SPs:\s*(.+)$/),
      moves: lines.filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim()),
    };
    return { ...s, exact: !!s.sps };
  });
  const source = !sets.length ? null : sets.some((s) => s.sps) ? 'team-screen' : sets.some((s) => s.ability || s.nature) ? (ownSheet ? 'team-screen' : 'open-sheet') : 'preview';
  for (const s of sets) s.missing = source === 'team-screen' && !s.exact ? [!s.item && 'item', !s.ability && 'ability'].filter(Boolean) : [];
  return { source, exact: sets.filter((s) => s.exact).length, sets };
}
