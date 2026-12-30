'use client';
import { useEffect, useState } from 'react';
import { RefreshCw, Pause, Play, Tv, Clock, PenLine, X } from 'lucide-react';
import { YoutubeIcon, InstagramIcon } from '@/components/BrandIcons';
import { Button } from '@/components/untitledui/base/buttons/button';
import { Card, Chip, BrandMark, PageSkeleton, EmptyState } from '@/components/ui';
import { BRAND_META } from '@/lib/site-data';

function toPkTime(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return hhmm;
  const total = ((Number(m[1]) * 60 + Number(m[2]) + 300) % 1440 + 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const min = String(total % 60).padStart(2, '0');
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${min} ${ampm}`;
}

function formatPkSlots(slots = [], longSlot = '') {
  const shorts = (slots || []).map(toPkTime).filter(Boolean);
  const doc = longSlot ? toPkTime(longSlot) : '';
  const parts = [];
  if (shorts.length) parts.push(shorts.join(', '));
  if (doc && (!shorts.includes(doc) || shorts.length > 1)) parts.push(`Docs ${doc}`);
  else if (doc && shorts.includes(doc)) parts[0] = `${shorts[0]} (Shorts & Docs)`;
  return parts.join(' · ') || '—';
}

export default function Overview() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [topicDrafts, setTopicDrafts] = useState({});
  const [editingTopicSlug, setEditingTopicSlug] = useState('');

  const load = (fresh = false) =>
    fetch('/api/overview' + (fresh ? '?fresh=1' : ''))
      .then((r) => r.json())
      .then((ov) => {
        setData(ov);
        setErr(false);
      })
      .catch(() => setErr(true));

  useEffect(() => {
    load();
    const t = setInterval(() => load(), 60000);
    return () => clearInterval(t);
  }, []);

  if (err)
    return (
      <EmptyState
        icon={RefreshCw}
        title="Could not reach the engine"
        sub="The /api/overview endpoint did not answer. Check that the studio server is running, then retry."
      />
    );
  if (!data) return <PageSkeleton variant="overview" />;

  const active = (data.channels || []).filter((c) => c.active);
  const ytAllPaused = active.length > 0 && active.every((c) => c.flowPaused);
  const ytActiveCount = active.filter((c) => !c.flowPaused).length;

  const igChannels = active.filter((c) => c.igEnabled);
  const igAllPaused = igChannels.length > 0 && igChannels.every((c) => c.igPaused);
  const igActiveCount = igChannels.filter((c) => !c.igPaused).length;

  const toggleAllYt = async (on) => {
    setBusyKey('yt:all');
    setActionErr('');
    let fails = 0;
    for (const c of active) {
      try {
        const r = await fetch('/api/channels/flow', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: c.slug, on }),
        });
        if (!r.ok) fails += 1;
      } catch {
        fails += 1;
      }
    }
    if (fails) setActionErr(`Failed to update ${fails} YouTube channel(s).`);
    await load(true);
    setBusyKey('');
  };

  const toggleAllIg = async (on) => {
    setBusyKey('ig:all');
    setActionErr('');
    try {
      const r = await fetch('/api/channels/ig-flow', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'all', on }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setActionErr(d.error || 'Failed to update Instagram state.');
    } catch {
      setActionErr('Network error updating Instagram state.');
    }
    await load(true);
    setBusyKey('');
  };

  const toggleChannelYt = async (slug, currentlyPaused) => {
    setBusyKey(`yt:${slug}`);
    setActionErr('');
    try {
      const r = await fetch('/api/channels/flow', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, on: Boolean(currentlyPaused) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setActionErr(d.error || 'Failed to update YouTube state.');
      await load(true);
    } catch {
      setActionErr('Network error updating YouTube state.');
    } finally {
      setBusyKey('');
    }
  };

  const toggleChannelIg = async (slug, currentlyPaused) => {
    setBusyKey(`ig:${slug}`);
    setActionErr('');
    try {
      const r = await fetch('/api/channels/ig-flow', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, on: Boolean(currentlyPaused) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setActionErr(d.error || 'Failed to update Instagram state.');
      await load(true);
    } catch {
      setActionErr('Network error updating Instagram state.');
    } finally {
      setBusyKey('');
    }
  };

  const saveTopicOverride = async (slug) => {
    const topic = String(topicDrafts[slug] || '').trim();
    if (!topic) return;
    setBusyKey(`topic:${slug}`);
    setActionErr('');
    try {
      const r = await fetch('/api/channels/topic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, topic }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setActionErr(d.error || 'Failed to save next topic override.');
      } else {
        setTopicDrafts((prev) => ({ ...prev, [slug]: '' }));
        setEditingTopicSlug('');
        await load(true);
      }
    } catch {
      setActionErr('Network error saving next topic override.');
    } finally {
      setBusyKey('');
    }
  };

  const clearTopicOverride = async (slug) => {
    setBusyKey(`topic:${slug}`);
    setActionErr('');
    try {
      const r = await fetch('/api/channels/topic', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setActionErr(d.error || 'Failed to clear next topic override.');
      } else {
        if (editingTopicSlug === slug) setEditingTopicSlug('');
        await load(true);
      }
    } catch {
      setActionErr('Network error clearing next topic override.');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div>
      <div className="mb-7">
        <h1 className="font-display text-display-md font-semibold tracking-tight text-fg-primary leading-tight text-balance">
          Welcome, Asim
        </h1>
      </div>

      {actionErr ? (
        <p className="text-[12px] mb-4" style={{ color: 'var(--bad)' }}>{actionErr}</p>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-7">
        <Card className="p-4 sm:p-5 flex items-center gap-x-3.5 gap-y-3 flex-wrap" style={ytAllPaused ? { borderColor: '#f59e0b66' } : undefined}>
          <span
            className="flex items-center justify-center w-10 h-10 rounded-xl shrink-0"
            style={{ background: 'color-mix(in srgb, #ff4444 12%, transparent)', color: '#ff4444' }}
          >
            <YoutubeIcon size={18} />
          </span>
          <div className="flex-1 min-w-0 basis-[180px]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[14px] font-bold text-ink">YouTube Autopilot</h2>
              <Chip tone={ytAllPaused ? 'warn' : ytActiveCount === active.length ? 'ok' : 'info'} dot={!ytAllPaused}>
                {ytAllPaused ? 'ALL PAUSED' : `${ytActiveCount}/${active.length} ACTIVE`}
              </Chip>
            </div>
            <p className="text-[11.5px] text-muted mt-1 leading-relaxed">
              {ytAllPaused
                ? 'All channels paused — no new Shorts or docs will be generated.'
                : 'Pause or resume YouTube production for all channels at once.'}
            </p>
          </div>
          <Button
            color={ytAllPaused ? 'primary' : 'secondary'}
            onClick={() => toggleAllYt(ytAllPaused)}
            isDisabled={busyKey !== '' || !active.length}
            iconLeading={ytAllPaused ? <Play size={14} /> : <Pause size={14} />}
            className="w-full sm:w-auto"
          >
            {busyKey === 'yt:all' ? 'Working…' : ytAllPaused ? 'Resume all YT' : 'Pause all YT'}
          </Button>
        </Card>

        <Card className="p-4 sm:p-5 flex items-center gap-x-3.5 gap-y-3 flex-wrap" style={igAllPaused ? { borderColor: '#f59e0b66' } : undefined}>
          <span
            className="flex items-center justify-center w-10 h-10 rounded-xl shrink-0"
            style={{ background: 'color-mix(in srgb, #ec4899 12%, transparent)', color: '#ec4899' }}
          >
            <InstagramIcon size={18} />
          </span>
          <div className="flex-1 min-w-0 basis-[180px]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[14px] font-bold text-ink">Instagram Reels</h2>
              <Chip tone={igAllPaused ? 'warn' : igActiveCount === igChannels.length ? 'ok' : 'info'} dot={!igAllPaused}>
                {igAllPaused ? 'ALL PAUSED' : `${igActiveCount}/${igChannels.length} ACTIVE`}
              </Chip>
            </div>
            <p className="text-[11.5px] text-muted mt-1 leading-relaxed">
              {igAllPaused
                ? 'All IG accounts paused — reels stay queued and YouTube still publishes.'
                : 'Pause or resume Instagram Reel posting across all IG accounts.'}
            </p>
          </div>
          <Button
            color={igAllPaused ? 'primary' : 'secondary'}
            onClick={() => toggleAllIg(igAllPaused)}
            isDisabled={busyKey !== '' || !igChannels.length}
            iconLeading={igAllPaused ? <Play size={14} /> : <Pause size={14} />}
            className="w-full sm:w-auto"
          >
            {busyKey === 'ig:all' ? 'Working…' : igAllPaused ? 'Resume all IG' : 'Pause all IG'}
          </Button>
        </Card>
      </div>

      <div>
        <div className="flex items-center gap-2 mb-3">
          <Tv size={15} className="text-muted" />
          <h2 className="section-title">Channels</h2>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {active.map((c) => {
            const meta = BRAND_META[c.slug];
            const slotText = formatPkSlots(c.slots, c.longSlot);
            return (
              <Card key={c.slug} hover className="p-4 sm:p-5">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    {c.yt?.avatar ? (
                      // eslint-disable-next-line @next/next/next/no-img-element
                      <img src={c.yt.avatar} alt={c.label} className="w-11 h-11 rounded-lg object-cover shrink-0 border border-line" />
                    ) : (
                      <BrandMark short={meta?.short || c.short || c.label?.slice(0, 2).toUpperCase() || '•'} accent={c.accent} size={44} />
                    )}
                    <div className="min-w-0">
                      <h3 className="font-display text-[17px] font-bold tracking-tight text-ink text-balance break-words">{c.label}</h3>
                      <p className="text-[11px] text-faint font-mono mt-0.5 flex items-start gap-1.5 tnum">
                        <Clock size={11} className="shrink-0 mt-0.5" /> <span>Slots: {slotText}</span>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="inset-tile p-1">
                  {c.yt ? (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 px-2.5 sm:px-3 py-2.5 rounded-lg hover:bg-surface-2 transition-colors">
                      <span className="flex items-center justify-center w-7 h-7 rounded-md shrink-0" style={{ background: 'color-mix(in srgb, #ff4444 12%, transparent)', color: '#ff4444' }}>
                        <YoutubeIcon size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[12px] font-semibold text-ink truncate">YouTube</span>
                        {c.yt.error ? <span className="block text-[11px] text-faint font-mono truncate">{c.yt.error}</span> : null}
                      </span>
                      <div className="flex items-center gap-2 shrink-0 ml-auto">
                        {c.flowPaused ? <Chip tone="warn">PAUSED</Chip> : <Chip tone="ok" dot>ACTIVE</Chip>}
                        <Button
                          size="sm"
                          color={c.flowPaused ? 'primary' : 'secondary'}
                          onClick={() => toggleChannelYt(c.slug, c.flowPaused)}
                          isDisabled={busyKey !== ''}
                          iconLeading={c.flowPaused ? <Play size={12} /> : <Pause size={12} />}
                        >
                          {c.flowPaused ? 'Resume' : 'Pause'}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {c.igEnabled ? (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 px-2.5 sm:px-3 py-2.5 rounded-lg hover:bg-surface-2 transition-colors">
                      <span className="flex items-center justify-center w-7 h-7 rounded-md shrink-0" style={{ background: 'color-mix(in srgb, #ec4899 12%, transparent)', color: '#ec4899' }}>
                        <InstagramIcon size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[12px] font-semibold text-ink truncate">Instagram</span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0 ml-auto">
                        {c.igPaused ? <Chip tone="warn">PAUSED</Chip> : <Chip tone="ok" dot>ACTIVE</Chip>}
                        <Button
                          size="sm"
                          color={c.igPaused ? 'primary' : 'secondary'}
                          onClick={() => toggleChannelIg(c.slug, c.igPaused)}
                          isDisabled={busyKey !== ''}
                          iconLeading={c.igPaused ? <Play size={12} /> : <Pause size={12} />}
                        >
                          {c.igPaused ? 'Resume' : 'Pause'}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {!c.yt && !c.igEnabled ? <p className="text-[12px] text-faint px-3 py-3">No accounts linked yet.</p> : null}
                </div>

                {!c.external ? (
                  <div className="mt-3 pt-3 border-t border-line">
                    {c.topicOverride && editingTopicSlug !== c.slug ? (
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <span className="flex items-center justify-center w-6 h-6 rounded-md shrink-0 text-info" style={{ background: 'color-mix(in srgb, var(--info) 12%, transparent)' }}>
                          <PenLine size={12} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Chip tone="info">NEXT TOPIC</Chip>
                            <span className="text-[12px] font-medium text-ink truncate" title={c.topicOverride.text}>
                              {c.topicOverride.text}
                            </span>
                          </div>
                          <p className="text-[10.5px] text-faint mt-0.5">Overrides the next video — clears automatically after upload.</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                          <Button
                            size="sm"
                            color="secondary"
                            isDisabled={busyKey !== ''}
                            onClick={() => {
                              setTopicDrafts((prev) => ({ ...prev, [c.slug]: c.topicOverride.text }));
                              setEditingTopicSlug(c.slug);
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            color="secondary"
                            isDisabled={busyKey !== ''}
                            onClick={() => clearTopicOverride(c.slug)}
                            iconLeading={<X size={12} />}
                          >
                            {busyKey === `topic:${c.slug}` ? 'Clearing…' : 'Clear'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <form
                        className="flex flex-wrap sm:flex-nowrap items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          saveTopicOverride(c.slug);
                        }}
                      >
                        <input
                          type="text"
                          className="input flex-1 min-w-0 h-8 py-1 px-2.5 text-[12px]"
                          placeholder="Override next video topic or title…"
                          maxLength={240}
                          value={topicDrafts[c.slug] ?? ''}
                          onChange={(e) => setTopicDrafts((prev) => ({ ...prev, [c.slug]: e.target.value }))}
                          disabled={busyKey !== ''}
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            type="submit"
                            size="sm"
                            color="primary"
                            isDisabled={busyKey !== '' || !String(topicDrafts[c.slug] || '').trim()}
                          >
                            {busyKey === `topic:${c.slug}` ? 'Saving…' : 'Set topic'}
                          </Button>
                          {editingTopicSlug === c.slug ? (
                            <Button
                              type="button"
                              size="sm"
                              color="secondary"
                              isDisabled={busyKey !== ''}
                              onClick={() => setEditingTopicSlug('')}
                            >
                              Cancel
                            </Button>
                          ) : null}
                        </div>
                      </form>
                    )}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}
