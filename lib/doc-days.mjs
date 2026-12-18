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

/**
 * Next UTC ISO publish timestamp for a documentary on a scheduled docDay at
 * `kit.longSlot` (at least 35 minutes from `now`). Enables pre-scheduling this
 * week's upcoming Sunday slot even when uploaded on Friday or Saturday.
 */
export function nextDocSlot(kit = {}, now = new Date()) {
  const [hh, mm] = String(kit?.longSlot || '15:00').split(':').map(Number);
  const h = Number.isFinite(hh) ? hh : 15;
  const m = Number.isFinite(mm) ? mm : 0;
  const days = docDaysOf(kit);
  const minMs = now.getTime() + 35 * 60 * 1000;
  for (let offset = 0; offset <= 7; offset++) {
    const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset, h, m, 0));
    if (slot.getTime() <= minMs) continue;
    if (!days.length || days.includes(DAY_NAMES[slot.getUTCDay()])) {
      return slot.toISOString().replace(/\.\d+Z$/, 'Z');
    }
  }
  const fallback = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, h, m, 0));
  return fallback.toISOString().replace(/\.\d+Z$/, 'Z');
}
