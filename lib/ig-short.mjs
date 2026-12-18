// Instagram cut of a Short (12-06, owner go). Built in the same render pass as
// the YouTube Short, from the same voice and clips; the YouTube render is not
// touched. Instagram Insights (Nov 24 - Dec 6) showed every reel reached only
// non-followers who left after 2-9 s of a ~39 s video, so this cut changes the
// opening only where it lost them:
//   - no "WATCH TILL THE END" kicker (engagement-bait wording)
//   - the hook is shown once: big on the card, no karaoke captions repeating it
//   - pauses in the voice longer than 0.3 s are shortened (the YouTube Short
//     had 0.5-0.8 s of dead air at 3.3 s, 4.3 s and 6.3 s)
//   - no fade from black; the hook slowly pushes in, so the first frame moves
//   - point 1 cuts to a new shot (YouTube holds one shot for ~8 s)
//   - no channel footer on cards (removed across all Shorts and IG Reels)
// Pure helpers only (unit-tested in tests/ig-short.test.mjs).

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Shorten every pause longer than `maxGap` seconds to `maxGap`, trim the lead
 * silence to `lead` and the tail to `tail`. Returns the audio spans to keep,
 * the word timings moved onto the shortened audio (same words, same order, so
 * caption word offsets such as capSkip still apply) and the new duration.
 * Returns null when there are no timed words.
 */
export function compressPauses(words, { maxGap = 0.3, lead = 0.05, tail = 0.25, duration = null } = {}) {
  const ws = (words || []).filter((w) => Number.isFinite(w?.s) && Number.isFinite(w?.d));
  if (!ws.length || ws.length !== (words || []).length) return null;
  const end = (w) => w.s + Math.max(0, w.d);
  const audioEnd = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const keep = [];
  let a = Math.max(0, ws[0].s - lead);
  let lastEnd = end(ws[0]);
  for (let i = 0; i < ws.length - 1; i++) {
    lastEnd = Math.max(lastEnd, end(ws[i]));
    const next = ws[i + 1].s;
    if (next - lastEnd > maxGap) {
      keep.push([a, lastEnd + maxGap / 2]);
      a = next - maxGap / 2;
    }
  }
  lastEnd = Math.max(lastEnd, end(ws[ws.length - 1]));
  keep.push([a, Math.max(a + 0.05, Math.min(audioEnd, lastEnd + tail))]);

  const offsets = [];
  let total = 0;
  for (const [x, y] of keep) { offsets.push(total); total += y - x; }
  const mapT = (t) => {
    for (let k = keep.length - 1; k >= 0; k--) {
      if (t >= keep[k][0]) return offsets[k] + Math.min(t, keep[k][1]) - keep[k][0];
    }
    return 0;
  };
  const moved = ws.map((w) => {
    const s = mapT(w.s);
    return { ...w, s: round2(s), d: round2(Math.max(0.01, mapT(end(w)) - s)) };
  });
  return { keep: keep.map(([x, y]) => [round2(x), round2(y)]), words: moved, duration: round2(total) };
}

/** ffmpeg filtergraph that joins the kept spans of input 0's audio into [out]. */
export function buildKeepAudioFilter(keep) {
  const parts = keep.map(([x, y], k) => {
    const len = Math.max(0.02, y - x);
    return `[0:a]atrim=start=${x}:end=${y},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st=${round2(len - 0.01)}:d=0.01[k${k}]`;
  });
  const joins = keep.map((_, k) => `[k${k}]`).join('');
  return `${parts.join(';')};${joins}concat=n=${keep.length}:v=0:a=1[out]`;
}

/**
 * The card and caption plan for one section of the Instagram cut.
 * Hook: no kicker, and no captions when a headline is shown (the card or Urdu
 * ASS heading already shows the hook). Urdu kits keep `sec.ur` for Nastaliq
 * headings, falling back to `fallbackUrHook` so frame 0 still shows a title.
 * Everything else is the YouTube section unchanged.
 */
export function igSection(section, index, { fallbackUrHook = '' } = {}) {
  if (index !== 0) return { card: section, captions: true };
  if (section?.ur) {
    const big = section.ur.big || String(fallbackUrHook || '').trim();
    return {
      card: { ...section, kicker: '', ur: { ...section.ur, kicker: '', big } },
      captions: !big,
    };
  }
  return { card: { ...section, kicker: '' }, captions: !String(section?.big || '').trim() };
}

/**
 * Footage per section for the Instagram cut: like the YouTube plan, but
 * point 1 already cuts to the first scenery clip (the YouTube Short keeps the
 * hook's clip until point 2). Points 2+ and the closing follow the YouTube plan.
 */
export function planIgShots(ytShots, extraClips = []) {
  const shots = [...ytShots];
  if (shots.length > 2 && extraClips[0]) shots[1] = extraClips[0];
  return shots;
}

/**
 * Where to start reading a clip so a shot used again continues instead of
 * replaying the same frames. `used` = seconds of this clip already shown.
 */
export function clipStartOffset(clip, used = 0) {
  const start = Number(clip?.start) || 0;
  const span = Math.max(2, (Number(clip?.duration) || 12) - start - 0.5);
  return round2(start + (used % span));
}

/**
 * Per-section filtergraph for the Instagram cut. Same inputs and outputs as
 * the YouTube buildShortSegmentFilter (0 clip, 1 scrim, 2 voice, 3 card), but
 * no fade from black, and the hook (index 0) slowly pushes in.
 */
// cut (12-09, per-line footage): hard cuts between the ~3 s shots, no dip to
// black at the end of each one. Off = unchanged.
export function buildIgSegmentFilter({ index, dur, assFile, cut = false, scrim = true, capOverlay = false, capY = 1060 }) {
  const frame = `[0:v]crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',fps=30,`;
  const motion = index === 0
    // upscale first so the push-in does not jitter, then zoom 1.0 -> ~1.08
    ? `scale=1620:2880,zoompan=z='min(1+0.0009*on,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,`
    : `scale=1080:1920,`;
  const videoTail = capOverlay
    ? `[ov]ass=${assFile}:fontsdir=image-tools/fonts[va];[va][4:v]overlay=0:${capY}:format=auto:eof_action=pass,fps=fps=30:round=near,setsar=1,format=yuv420p[v];`
    : `[ov]ass=${assFile}:fontsdir=image-tools/fonts,fps=fps=30:round=near,setsar=1,format=yuv420p[v];`;
  const grade = scrim ? `,eq=saturation=1.04:contrast=1.06` : '';
  const bgOverlay = scrim
    ? `[1:v]scale=1080:1920,setsar=1[sc];[bv][sc]overlay=0:0[base];[base][3:v]overlay=0:0[ov];`
    : `[bv][3:v]overlay=0:0[ov];`;
  return frame + motion +
    `setsar=1,setpts=PTS-STARTPTS,format=yuv420p${grade}` +
    (cut ? '' : `,fade=t=out:st=${Math.max(0, dur - 0.35).toFixed(1)}:d=0.35`) + `[bv];` +
    bgOverlay +
    videoTail +
    `[2:a]apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a]`;
}
