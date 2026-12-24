// Whether a game is seen by a spectator: neither side is yours. A log without a profile (one whole game) shows it by the
// near side's HP, which a player sees in points and a spectator as a percentage. Imports nothing: the page loads it too.
export const isBroadcast = (match, events) => (match?.profile ? /^broadcast/.test(match.profile)
  : events.some((e) => e.type === 'turn' && Object.values(e.active?.you ?? {}).some((a) => a?.hp?.pct != null)));
