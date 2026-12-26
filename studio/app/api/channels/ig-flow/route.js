// IG FLOW CONTROL — per-channel or all-channel Instagram Reels pause/resume.
// PATCH { slug: 'everstoke' | 'ankahi-tareekh' | 'all', on: true | false }
// Writes `paused: true` (or deletes `paused` + `pausedUntil`) in yt-mcp/ig-state.json,
// preserving existing `posted` and `skipTitles` state.
import { getUser } from '@/lib/route-auth';
import { slugsForUser } from '@/lib/access';
import { readRepoJSON, writeRepoJSON } from '@/lib/channels-registry';
import { appendAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

const FILE = 'yt-mcp/ig-state.json';
const IG_SLUGS = ['everstoke', 'ankahi-tareekh'];

export async function PATCH(req) {
  const user = await getUser(req);
  if (!user) return Response.json({ error: 'not signed in' }, { status: 401 });
  const actor = user.email;

  const body = await req.json().catch(() => ({}));
  const { slug, on } = body;
  if (!slug || typeof on !== 'boolean') {
    return Response.json({ error: 'need slug + on(boolean)' }, { status: 400 });
  }

  let targets;
  if (slug === 'all') {
    if (user.role === 'client') {
      const owned = await slugsForUser(user).catch(() => null);
      targets = IG_SLUGS.filter((s) => owned?.includes(s));
      if (!targets.length) return Response.json({ error: 'no IG channels linked' }, { status: 403 });
    } else if (!['owner', 'staff'].includes(user.role)) {
      return Response.json({ error: 'not signed in' }, { status: 401 });
    } else {
      targets = IG_SLUGS;
    }
  } else {
    if (!IG_SLUGS.includes(slug)) {
      return Response.json({ error: 'no IG account configured for this channel' }, { status: 400 });
    }
    if (user.role === 'client') {
      const owned = await slugsForUser(user).catch(() => null);
      if (!owned || !owned.includes(slug)) return Response.json({ error: 'not your channel' }, { status: 403 });
    } else if (!['owner', 'staff'].includes(user.role)) {
      return Response.json({ error: 'not signed in' }, { status: 401 });
    }
    targets = [slug];
  }

  try {
    const st = (await readRepoJSON(FILE)) || {};
    delete st._allPaused;
    for (const s of targets) {
      st[s] = st[s] && typeof st[s] === 'object' ? { ...st[s] } : {};
      if (on) {
        delete st[s].paused;
        delete st[s].pausedUntil;
      } else {
        st[s].paused = true;
      }
    }
    await writeRepoJSON(FILE, st, `ig-flow: ${slug} ${on ? 'resumed' : 'paused'} (${actor})`);
  } catch (e) {
    return Response.json({ error: `ig-state: ${e.message}` }, { status: 502 });
  }

  try {
    await appendAudit(actor, on ? 'ig-flow-resume' : 'ig-flow-pause', slug);
  } catch { }
  return Response.json({ ok: true, slug, on });
}
