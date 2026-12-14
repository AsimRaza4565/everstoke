# Ankahi Tareekh — Instagram Reels Automation Status

Last updated: 2026-12-14

## 1. Completed (Code in this branch — `everstoke` & `diffday` untouched)
- `lib/ig-format.mjs`:
  - Set `IG_HANDLES['ankahi-tareekh'] = '@ankahi_tareekh_a5h'`.
  - Added Roman Urdu CTA in `IG_CTAS['ankahi-tareekh']` (`Tareekh ki aur ankahi kahaniyon ke liye @ankahi_tareekh_a5h ko follow karein.`).
  - Updated `buildIgCaption` to strip `... ko follow karein` lines from YouTube descriptions so the CTA is not duplicated.
- `ig-crosspost.mjs`:
  - Added `ankahi-tareekh` to `PAGE_MAP` (`'1542832752243055'` linked to `@ankahi_tareekh_a5h`) and `HASHTAGS`.
  - Added clean skips when `PAGE_MAP[slug]` is empty so queued reels are preserved without errors until setup finishes.
- `.github/workflows/ig-slot-poster.yml`:
  - Added `Restore ankahi-tareekh reels` cache step (`fb-outbox/ankahi-tareekh`).
- `.github/workflows/daily-sweeper.yml`:
  - Added `ankahi-tareekh` cache restore/save steps for sweeper-healed Shorts.
- `tests/ig-short.test.mjs` & `tests/niche-and-ig.test.mjs`:
  - Updated `igHandle('ankahi-tareekh')` expectation and added `buildIgCaption` unit test for `ankahi-tareekh` (`32/32` targeted IG/workflow/registry tests passing).

## 2. Completed (Instagram Account `@ankahi_tareekh_a5h`)
- Display Name: `Ankahi Tareekh`
- Bio: `Tareekh ki woh kahaniyan jo kabhi sunai nahi gayin. Saltanatein, jangein aur bhoole hue kirdar — har din ek nayi kahani.`
- Website link: `https://www.youtube.com/@ankahi-tareekh`
- Account Type & Privacy: **Public**, **Professional Creator** (`Digital creator` label visible on profile).
- Growth/Engagement settings: `Show account suggestions on profiles`, `Story shares`, `Posts and reels to stories`, `Reposts`, `Website embeds`, Tags/Mentions/Comments all enabled.

## 3. Remaining / Follow-up Items
1. **IG Profile Picture:** Confirm the Ankahi Tareekh logo/avatar is uploaded on `@ankahi_tareekh_a5h` (if not uploaded yet).
2. **Facebook Pages Check:** *(Done — verified in Graph API Explorer: Everstoke `1454565747743660` -> `@everstoke_a5h` and Ankahi Tareekh `1542832752243055` -> `@ankahi_tareekh_a5h`.)*
3. **Meta Token (`FB_PAGE_TOKEN`):** *(Done — extended token covering both Pages saved in GitHub Repository Secrets on 2026-12-14.)*
4. **Wire Page ID & Merge to `main`:** *(Done — `PAGE_MAP['ankahi-tareekh'] = '1542832752243055'` wired in `ig-crosspost.mjs` and merged to `main`.)*
5. **Scheduler (`cron-job.org`):** *(Done — `ankahi_tareekh-ig-slot` configured at `5 15 * * 1-6` UTC = `8:05 PM PKT` Mon–Sat, keeping `22:20 UTC` for Everstoke.)*
6. **Temporary 7-Video Backlog Drain (`TEMP ankahi-backfill`):**
   - Temporary code marked `TEMP (ankahi-backfill, 2026-12-14)` in `lib/ig-format.mjs`, `ig-crosspost.mjs`, and `tests/niche-and-ig.test.mjs` routes Ankahi to `03:05 UTC` (`8:05 AM PKT`, oldest old Short) and `15:05 UTC` (`8:05 PM PKT`, today's newest Short), while skipping Everstoke's `22:20 UTC` slot.
   - Add temporary `cron-job.org` `ig-slot` job at `5 3 * * *` (`03:05 UTC` = `8:05 AM PKT`).
   - **Cleanup after ~7 days (once old Dec 7–14 Shorts finish):** delete the `5 3 * * *` `cron-job.org` job and remove the `TEMP (ankahi-backfill, 2026-12-14)` blocks in `lib/ig-format.mjs`, `ig-crosspost.mjs`, and `tests/niche-and-ig.test.mjs`.
7. **Later (`tiny-whys`):**
   - Set up the same IG outbox/cache/slot-poster pipeline in the separate `tiny-whys` repository.
