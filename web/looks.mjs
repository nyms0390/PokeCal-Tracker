// How often the page's looks for the game (/api/locate) are answered during a capture. A look that finds nothing to
// read tries every screen at every likely place, about a hundred lines, and on the site it shares the visitor's
// processor with the reader. The app looks every 5 s; here, once the capture's screen was read, one look in `everyMs`
// is answered and the others are told `skipped`, which the page takes as "no news".
export function createLooks(everyMs = 60000) {
  let reads = {}; // the capture whose screen was read: { log, profile, at: the last look that was answered }
  return {
    // query: the look's (log: its capture, first: the screen in use). -> true: do not look now
    skip: (query, now) => !!query.get('log') && reads.log === query.get('log') && reads.profile === query.get('first') && now - reads.at < everyMs,
    // found: what the look read (the answer's `found`), or null. A team menu or sheet is not the battle's screen.
    answered(query, found, now) {
      const log = query.get('log');
      if (!log) return;
      if (found && !found.menu && !found.sheet) reads = { log, profile: found.profile, at: now };
      else if (reads.log === log) reads.at = now;
    },
  };
}
