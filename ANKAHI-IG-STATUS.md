# Ankahi Tareekh — Instagram Reels Automation Status

Last updated: 2026-12-14

## 1. Completed (Code in this branch — `everstoke` & `diffday` untouched)
- `lib/ig-format.mjs`:
  - Set `IG_HANDLES['ankahi-tareekh'] = '@ankahi_tareekh_a5h'`.
  - Added Roman Urdu CTA in `IG_CTAS['ankahi-tareekh']` (`Tareekh ki aur ankahi kahaniyon ke liye @ankahi_tareekh_a5h ko follow karein.`).
  - Updated `buildIgCaption` to strip `... ko follow karein` lines from YouTube descriptions so the CTA is not duplicated.
- `ig-crosspost.mjs`:
  - Added `ankahi-tareekh` to `PAGE_MAP` (empty `''` placeholder until FB Page ID is added) and `HASHTAGS`.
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

## 3. Remaining Steps (Next Session)
1. **IG Profile Picture:** Upload the Ankahi Tareekh logo/avatar on `@ankahi_tareekh_a5h`.
2. **Facebook Pages Check:**
   - Verify **Everstoke** (`1454565747743660`) is active under *Pages you manage* and `@everstoke_a5h` is linked.
   - Ensure the **Ankahi Tareekh** Facebook Page exists, is active, and is linked to `@ankahi_tareekh_a5h`.
3. **Meta Token (`FB_PAGE_TOKEN`):**
   - In Meta Graph API Explorer (`me/accounts?fields=id,name,instagram_business_account{username,id}`), confirm **both** Everstoke (`@everstoke_a5h`) and Ankahi Tareekh (`@ankahi_tareekh_a5h`) appear.
   - Generate/extend a long-lived token covering **both** Pages (`pages_show_list`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish`) and update `FB_PAGE_TOKEN` in GitHub Repository Secrets.
4. **Wire Page ID & Merge to `main`:**
   - Put the Ankahi Tareekh Facebook Page ID into `PAGE_MAP['ankahi-tareekh']` in `ig-crosspost.mjs`.
   - Run `node --test tests/niche-and-ig.test.mjs tests/ig-handover.test.mjs tests/ig-short.test.mjs tests/workflow-validator.test.mjs tests/registry.test.mjs`, then merge/rebase onto `main` and push.
5. **Scheduler (`cron-job.org`):**
   - Add an `ig-slot` `repository_dispatch` schedule at `5 15 * * 1-6` (`15:05 UTC` Mon–Sat = `8:05 PM PKT`), keeping `22:20 UTC` (`3:20 AM PKT`) for Everstoke.
6. **Later (`tiny-whys`):**
   - Set up the same IG outbox/cache/slot-poster pipeline in the separate `tiny-whys` repository.
