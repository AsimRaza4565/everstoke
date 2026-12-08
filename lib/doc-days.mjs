// #96 DOC CADENCE — long-form supply for the clips-first lane. Kits may list
// several doc days (docDays: ['Tue','Fri']); the legacy single docDay keeps
// working; a kit with neither means docs are not scheduled for that channel.
// Weekday names are UTC ('Sun'..'Sat') matching yt-deepdive's existing guard.

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function docDaysOf(kit = {}) {
  if (Array.isArray(kit.docDays) && kit.docDays.length) return kit.docDays;
  if (kit.docDay) return [kit.docDay];
  return [];
}

// 12-08 (first: diffday, Mon-Fri): a kit's shortDays (cadence.json) now gate the
// generated Shorts lane too. No shortDays = every day, so channels without the
// field run exactly as before (Sunday stays the network-wide break either way).
export function isShortDay(kit, utcDate = new Date()) {
  const days = Array.isArray(kit?.shortDays) ? kit.shortDays : [];
  if (!days.length) return true;
  return days.includes(DAY_NAMES[utcDate.getUTCDay()]);
}

export function isDocDay(kit, utcDate = new Date()) {
  const days = docDaysOf(kit);
  if (!days.length) return false;
  return days.includes(DAY_NAMES[utcDate.getUTCDay()]);
}
