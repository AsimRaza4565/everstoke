# Everstoke revamp: story Shorts + per-line footage

Status as of 2026-12-10 ~05:40 UTC (first written 2026-12-09 ~14:00 UTC). All times are UTC (PKT = UTC+5).

## Why

Everstoke Shorts went from 200–300 views each (through ~Nov 23) to 30–80 since Nov 25. Viewers who start a
Short mostly stay (65–97% watched), but too few stop scrolling: each Short was a hook + 4 numbered tips over the
same dark mountain clip. The owner's other channel (Tiny Whys) went from under 500 views to 800–1,240 after
switching to one clear story with footage that matches every spoken line. This revamp brings that to Everstoke.

## Where it stands

| Item | State |
|---|---|
| Story-script prompt + validator (Everstoke only) | done, tested |
| Per-line footage picker (search + Gemini vision check) | done, tested |
| Kit option routing (`brollMode: 'per-line'` on everstoke only) | done, tested |
| Fallback chain (never lose a day) | done, tested |
| `npm test` | **525/525 passing** (27 tests in `tests/everstoke-per-line.test.mjs`) |
| Gemini quota handling (12-10) | done, tested: flash-lite first, models out of quota dropped, picker stops when vision is down |
| Dry run 1 (13:20–13:34 UTC) | rendered, NOT uploaded; 4/10 lines matched, see below |
| Fixes after dry run 1 | done (thumbnail, review log, call spacing, simpler visuals in the prompt) |
| Ready for the first dry run | **yes** (see "12-10 update") |
| Dry run 2 (2026-12-09 13:52 UTC) | **stopped part-way**: every vision call got HTTP 429 (free-tier Gemini limit), so every line fell back to scenery. Re-run needed. |
| Live in CI | **NOT yet**: the next real Everstoke run after this branch is merged uses the new path |

## 12-10 update: Gemini quota

Cause of the dry-run-2 failures, confirmed from the API's error: the free tier allows **20 requests per day per
flash model** (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`, resets ~08:00 UTC = midnight Pacific). Five
flash models ≈ 100/day on Everstoke's key; dry run 1 alone sent 52 (each failover between models counts), plus
the 01:07 CI run. At 05:16 UTC on 12-10 every flash model still answered 429; `gemini-flash-lite-latest` answered.

Changes (`lib/line-footage.mjs`, `lib/gemini-text.mjs`, `youtube-engine.mjs`):
- `LINE_VISION_MODELS`: `gemini-flash-lite-latest` first (own, larger daily allowance), then the flash models.
  Checked on dry-run-1 clips: right clips scored 8/8/8 and wrong ones 2/0/2, the same verdicts the flash models
  gave; on line 1's real contact sheet it shortlisted the two marble statues (the right answer). 7 requests.
- `makeAskVision`: a model that answers 429 twice is not asked again in the run (`geminiJson` now also
  returns the errors of models that failed before the one that answered); when every model is out,
  `budget.down` is set, logged once, and the remaining lines go straight to the fallback with no 20 s waits and
  no Pixabay searches. The summary log line names it.
- Nude/naked/bikini/lingerie tags are filtered before the AI sees a clip; the scoring rules name nudity.
- 4 new tests (27 in the file).

Still unknown: flash-lite's exact daily allowance (only visible when exceeded). Watch the per-line summary's
"(N requests)" in the dry run.

When to dry-run: outside Tiny Whys' windows (08:40–11:00, 14:40–17:20 UTC). Best right after the flash quota
reset, 08:00–08:25 UTC (the script brain's Gemini call works again; a run takes ~12 min), or 11:20–14:00 UTC.
Before 08:00 UTC the script falls to Groq (weaker facts, see run 1) but the footage checks work on flash-lite.

## 12-10 go-live (merged to main)

- Branch merged into main. Dry run 6 (Franklin, "Why Franklin Woke Up At Five") uploaded by hand
  into the 12-10 22:35 UTC slot as `7H_ZoLL5xNI` (old-code "Can You Reset Your Mind?" deleted).
- `pausedUntil: 2026-12-11` in yt-mcp/state/everstoke.json: no Everstoke Short on 12-11 UTC
  (owner). First CI run of the new code: 12-12 01:07 UTC (publishes 22:35 UTC).
- Instagram: the deleted video's reel is skipped (`skipTitles` in yt-mcp/ig-state.json); Franklin's
  IG cut is archived as `7H_ZoLL5xNI.ig.mp4` and queued by `ig-inject.mjs` from
  yt-mcp/ig-inject.json. IG is one day behind since the 12-08 upload failure (one reel per slot,
  oldest first): 12-10 22:20 posts the 12-09 reel, 12-11 22:20 Franklin.
- Everstoke kit `firstComment`: "What would you have done in their place? 👇 Subscribe for one
  true story every day." (was the list-era "Which one hit hardest?").

## 12-10 update 2: dry runs 3-6, three fixes (owner go)

Testing key: `BACKUP_KEY` in `.env` (owner 12-10, its own Google project, for tests
and new channel setup; never borrow another channel's key). The dry-run script uses it
when run with `USE_BACKUP_KEY=1`; production still uses `GEMINI_API_KEY`.

Fixes, all in the everstoke-only path:
1. **Fallback order** (`lib/line-footage.mjs`): an opening with no match borrows the
   best-scoring later shot (exactly its vision-checked moment); a missed line keeps a
   real match running once; only then mood scenery; a scenery shot never runs on.
2. **Period rule** in the picker and the review: stories before 1900 score modern
   people, uniforms, cars, streets and buildings 0-4 on every line (the viewer line may
   show present-day life). Close-ups of hands/objects that show the line count.
3. **Fact check** (`buildMomentReviewPrompt`, `generateMomentScript`): Gemini reviews
   every draft (ok / fixed / reject; reject -> one redraft -> fallback script), keeps
   the draft's simple stock visuals, tries 4 Gemini models in turn (a 503 hands over).
   If every model is unavailable the UNREVIEWED draft is used and logged (never lose a
   day) — owner may prefer Ankahi's rule (skip the day instead).

| Run | Story | Matched | Kept | Borrowed | Scenery | Vision calls |
|---|---|---|---|---|---|---|
| 3b (old code) | Marcus at dawn | 7 | 0 | – | 3 | 37 |
| 4 (old code) | Musashi cave | 7 + 1 spare | 0 | – | 2 | 42 |
| 5 (fixes 1-3) | Napoleon, Ulm 1805 | 3 | 4 | 1 | 2 | 44 |
| 6 (tuned) | Franklin's 5 a.m. question | 9 | 1 | 0 | 0 | 35 |

Run 5 showed the fact check rewriting visuals into staged scenes ("Napoleon standing
over a map table") — fixed in run 6 by keeping the draft's visuals. Run 6 contact
sheet: `tmp/dry-run-everstoke-2026-12-10-run6/contact-sheet.jpg` (local only).
Run 6 weak spots: line 5 (a nearly empty frame, pen tip at the edge), line 6
(handwriting in Spanish is readable). Local music download from incompetech can
trickle for minutes (dry-run script now prefers cached approved tracks).

## What changed

New files:
- `lib/moment-script.mjs`: Everstoke's story prompt (`buildMomentStoryPrompt`), validator
  (`momentScriptProblems` / `validMomentScript`), normalizer (`normalizeMomentScript`), `momentLines`.
- `lib/line-footage.mjs`: per-line picker: `cachedSearch` (Pixabay, 24 h cache in `pixabay-pool/search-cache`),
  `sharedKeyBusy` (Tiny Whys windows), contact sheet → shortlist → start/end-frame moment check
  (`findLineClip`), `collectLineFootage` (fallback chain), `makeLineDeps` (real I/O), `makeAskVision` (Gemini
  vision with 429 retry + 3 s spacing), `splitPoint`, `cropFilter`, review prompt.
- `tests/everstoke-per-line.test.mjs`: 23 tests.

Changed files:
- `youtube-engine.mjs`
  - `generateYouTubeScript`: kit `script.storyKind === 'moment'` → `generateMomentScript` (Diffday's prompt untouched).
  - `shortsFootageMode(brand)`: `'per-line'` (everstoke) / `'library'` (ankahi-tareekh) / `'brand'` (diffday) / `'scenery'`.
  - `renderYouTubeScriptShort`: on the per-line path, voice first → `perLineShots` (pick, cut each line to a
    9:16 file, one review look, mark used) → render. If the whole per-line step throws, the classic scenery
    layout takes over with the same voice.
  - `perLineDuration` (0.45 s after the last word, min 1.8 s), `cutLineShot`, `perLineShots`.
  - `buildShortSegmentFilter({ cut })`: hard cuts on the per-line path (no fade from black, no dip per shot).
  - Story hook card shows `cardHeadline`; thumbnail uses `cardHeadline`; moment closing kicker "REMEMBER THIS".
- `lib/ig-short.mjs`: `buildIgSegmentFilter({ cut })`; per-line IG cut uses the same per-line shots.
- `lib/gemini-text.mjs`: `geminiJson` takes optional `images` and `onRequest` (backward compatible).
- `youtube-clips.mjs`: exports `askQueryModel`, `loadUsed`, `markClipsUsed`, `ensureClipFile` (download split
  out so rejected candidates are not marked used).
- `yt-mcp/studio-channels.json` (everstoke kit, this one wins) and `yt-brands/brands.mjs` (kept in step):
  `script: { format: 'story', storyKind: 'moment', targetSeconds: 36, beatsMin: 8, beatsMax: 10, lineWords: '6-12', wordsMin: 80, wordsMax: 120 }`,
  `brollMode: 'per-line'`. Voice (am_adam), music, slot 22:35 UTC unchanged.
- `tests/diffday-channel.test.mjs`, `tests/diffday-quality.test.mjs`: two assertions that pinned "Everstoke has
  no story format / no brollMode" now pin "Everstoke uses its own kind, never Diffday's".

Not touched: ankahi-tareekh (clip library), diffday (`brollMode 'brand'` + `brollTags`), the 10k quota gate,
upload flow, sweeper.

## How the new path works

Script (one call through the normal script brain, `routeAndCall('script-gen')`):
- ONE real, checkable moment (figure, situation, what they did/wrote, why it matters to "you").
- JSON: `figure, moment, facts[], thumb_headline (title ≤8 words), card (≤4 words caps), subject,
  hook{line,visual,queries}, beats[8-10]{line,visual,queries}, closing{line,visual,queries}`.
- Validator rejects: numbered-list wording, hook >10 words, title >8 words, missing visual/queries, wrong beat
  count, 80–120 total words violated, <2 facts, a quote not listed in facts, an empty-scenery hook visual.
- Log: `[YT Script] facts to check: ...` (owner checks these).

Footage, per spoken line:
1. search the line's queries (cached 24 h; refused in 08:40–11:00 and 14:40–17:20 UTC unless cached)
2. contact sheet of ≤16 candidates → Gemini shortlist (whole narration as context)
3. for ≤2 shortlisted clips: download, frame grid of 4 start times × 3 crops (start + end frame each) → Gemini picks crop + start and scores the worse frame
4. win at 7 (8 for the opening); else ask for new searches (Groq → Gemini), up to 3 rounds
5. no winner → best clip that scored ≥6 → old scenery-pool clip for that line → previous shot
6. a line longer than 5 s takes two clips
7. after picking: one review look at a frame of every line; ≤3 flagged lines get one re-pick
- Cap: 48 vision calls per video. Log: `[broll] per-line summary: … vision calls N (M requests), new searches asked K`.

## Dry run 1 results (2026-12-09, 13:20–13:34 UTC, local, not uploaded)

Script (Groq, Gemini was 503): "Why Marcus Meditated During a Plague", 10 lines, 37.6 s, IG cut 35.2 s.
Vision: 23 calls (52 HTTP requests: many 429 retries across models), 8 new-search requests.

| Line | Text | Picture | Fits? |
|---|---|---|---|
| 1 | A philosopher wrote peace while death stalked him. | marble statue of a bearded Roman (8/10) | yes, frame 1 |
| 2 | Marcus was camped near the Danube with his legions. | coastline/sea (scenery fallback) | no |
| 3 | The Antonine Plague was killing soldiers and civilians alike. | sea of clouds (fallback) | no |
| 4 | At night, he lit a lamp and opened his journal. | aerial modern street with signage (fallback) | no |
| 5 | He recorded thoughts on control, suffering, and inner calm. | dark ocean (fallback) | no |
| 6 | Those notes became the first book we now call Meditations. | old manuscript opened by hand (9/10) | yes |
| 7 | He never intended publication; it was a private guide. | sunny aerial beach with umbrellas (fallback) | no |
| 8 | Centuries later, soldiers still read it before battle. | helmeted soldier reading by candlelight (8/10) | yes |
| 9 | His discipline shows calm can thrive even in catastrophe. | sunbeams in misty forest (6/10, mood only) | loosely |
| 10 | Write your own steady thoughts when chaos surrounds you. | handwriting on old paper (8/10) | yes |

Findings:
- Every picture the picker chose itself fits. All 5 misses are fallback lines: the script asked for scenes stock
  sites do not have ("legions camped by the Danube", "scroll with Greek letters", "leather journal with a lock").
- Fixed after run 1: the prompt now asks for simple common stock subjects / a timeless detail (candle, quill,
  marble statue, roman soldiers, campfire); new-search suggestions say the same.
- Bug fixed: thumbnail was skipped (the opening shot file was deleted before the frame was taken).
- Bug fixed: the final review printed "every line fits" when all models returned 429; now it says "unavailable".
- Added 3 s spacing between vision calls.
- Script accuracy (not footage): Groq invented details: "in 170 AD", "the first book", "soldiers still read it
  before battle". The `facts` list shows them, but nothing blocks them yet.

Dry run 2 (13:52 UTC): script was simpler-visual as intended (queries "roman soldiers", "candle", "quill writing",
"old book"...), but every vision call returned HTTP 429 on all 4 models → lines 1–4 fell back to scenery → run
stopped by owner request. No conclusion about the new prompt yet.

Dry-run output (gitignored, only on the first machine): `tmp/dry-run-everstoke-2026-12-09/`
(`contact-sheet.jpg`, `script.json`, `footage.json`, `short.mp4`, `instagram.mp4`, `meta.json`).

## Open items / next steps

1. **Gemini vision quota (mitigated 12-10, see above; was blocking).** The free tier ran out after ~1 video's worth of calls (52 requests) +
   script calls. In CI that would turn most lines into scenery fallbacks. Options (owner decision): paid tier
   on Everstoke's key, a separate key for footage checks (e.g. `GEMINI_API_KEY_EVERSTOKE`, wired through
   `lib/channel-keys.mjs`), fewer calls (1 moment per round, 2 rounds), or a cheaper model first. Never use the
   tiny-whys key.
2. **Re-run the dry run** (after the quota resets: midnight PT = 08:00 UTC, but 08:40–11:00 is Tiny Whys' window,
   so run 11:20–14:00 UTC or 17:20–24:00 UTC) and check the contact sheet line by line again.
3. **Script fact check (suggested, not approved):** add a strict review pass like Ankahi's Urdu script
   (`buildUrduReviewPrompt`) that strikes invented dates/claims, or reject lines whose years are not in `facts`.
4. Watch the first CI run's log for `[YT Script] facts to check:` and `[broll] per-line summary:` before the
   22:35 UTC slot, and look at the video.
5. Owner house rule: only the owner merges; AGENTS.md (gitignored, local) got a §5 note; text below.

## Dry-run script (copy to a scratch folder; run with cwd = this repo)

`node <path>/dry-run.mjs tmp/dry-run-everstoke-<date>`: generates the script, renders the Short + IG cut,
writes a 1-frame-per-second contact sheet. No YouTube call, no upload, no state written. Refuses to run in
Tiny Whys' windows.

```js
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const { loadEnv } = await imp('lib/env.mjs');
loadEnv();
(await imp('lib/channel-keys.mjs')).applyChannelGeminiKey('everstoke');
const { generateYouTubeScript, renderYouTubeScriptShort, buildScriptMeta } = await imp('youtube-engine.mjs');
const { resolveBrand } = await imp('lib/brand-resolve.mjs');
const { pickApprovedTrack } = await imp('music-engine.mjs');
const { igHandle } = await imp('lib/ig-format.mjs');
const { sharedKeyBusy } = await imp('lib/line-footage.mjs');
const { resolveBinary } = await imp('lib/ffmpeg.mjs');

const busy = sharedKeyBusy();
if (busy) { console.error(`shared Pixabay key in use (${busy}) — not running`); process.exit(1); }
const out = process.argv[2] || 'tmp/dry-run-everstoke';
fs.mkdirSync(out, { recursive: true });
const slug = 'everstoke';
const b = resolveBrand(slug);
const page = { id: 'yt-' + slug, ytSlug: slug, name: b.label, niche: b.niche, ytBrand: b };
const state = JSON.parse(fs.readFileSync('yt-mcp/state/everstoke.json', 'utf8'));
const recent = (state.titleHistory || []).map((h) => String(h?.t || '').split('|')[0].trim()).filter(Boolean).reverse().slice(0, 10);
const sub = b.niches[Math.floor(Date.now() / 86400000) % b.niches.length];
const topic = `Sub-niche focus: "${sub}" (Channel Niche: "${b.niche}").
RECENT TITLES on this channel: ${recent.slice(0, 6).map((t) => `"${t}"`).join(', ')}. Your thumb_headline must use a different subject AND a different shape from these (question, why/how line, bold claim, number, or named figure).`;

let script = null;
for (let attempt = 1; attempt <= 3; attempt++) {
  script = await generateYouTubeScript(page, topic);
  if (script.source !== 'fallback') break;
}
if (script.source === 'fallback') { console.error('no usable script'); process.exit(1); }
fs.writeFileSync(path.join(out, 'script.json'), JSON.stringify(script, null, 2));

let music = null;
try { music = await pickApprovedTrack(JSON.parse(fs.readFileSync('yt-brands/approved-music.json', 'utf8'))[slug], { allowOwn: !b.musicStrict }); } catch {}
const r = await renderYouTubeScriptShort(page, script, music, igHandle(slug) ? { igVariant: { handle: igHandle(slug) } } : {});
fs.writeFileSync(path.join(out, 'short.mp4'), r.buffer);
if (r.thumb) fs.writeFileSync(path.join(out, 'thumbnail.jpg'), r.thumb);
if (r.igBuffer) fs.writeFileSync(path.join(out, 'instagram.mp4'), r.igBuffer);
fs.writeFileSync(path.join(out, 'footage.json'), JSON.stringify(r.footage || null, null, 2));
fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(buildScriptMeta(page, script, ''), null, 2));

const rows = Math.ceil(Math.ceil(r.duration) / 8);
execFileSync(resolveBinary('ffmpeg'), ['-y', '-v', 'error', '-i', path.join(out, 'short.mp4'), '-vf',
  `fps=1,scale=270:480,drawtext=fontfile=image-tools/fonts/Anton-Regular.ttf:text='%{eif\\:t\\:d}s':x=8:y=8:fontsize=34:fontcolor=yellow:box=1:boxcolor=black@0.7:boxborderw=6,tile=8x${rows}:padding=4:color=black`,
  '-frames:v', '1', '-q:v', '3', path.join(out, 'contact-sheet.jpg')]);
console.log(`saved to ${path.resolve(out)}`);
```

## AGENTS.md note (AGENTS.md is gitignored; add this to §5 on the other machine)

- **Everstoke story Shorts + per-line footage** (12-09, owner go, everstoke ONLY). Kit `script.format 'story'` +
  `script.storyKind 'moment'` (`lib/moment-script.mjs`): one real, checkable moment per Short (hook ≤10 words,
  8-10 beats, closing), every line `{line, visual, queries}`, a `facts` list logged as `[YT Script] facts to
  check:`, title = question/claim ≤8 words (`thumbHeadline`), `card` = short opening/thumbnail line. Diffday's
  story prompt is separate and unchanged. Kit `brollMode 'per-line'` (`lib/line-footage.mjs`, routed by
  `shortsFootageMode`): one clip per spoken line (two if the line runs >5s), Pixabay search cached 24h in
  `pixabay-pool/search-cache`, NEVER searched in tiny-whys' windows (08:40-11:00, 14:40-17:20 UTC —
  `sharedKeyBusy`), contact sheet → Gemini shortlist → start/end-frame crop check (7 to win, 8 for the opening,
  best ≥6 as spare) → scenery-pool fallback (old behaviour) → previous shot. One final review look at a frame
  per line (≤3 re-picks). Capped at 48 vision calls per video; log line `[broll] per-line summary: … vision
  calls N`. Hard cuts on this path. No clip library for Everstoke (owner). Tests:
  `tests/everstoke-per-line.test.mjs`. §6 test count: 521/521 (12-09).
