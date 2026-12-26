'use client';
import { useEffect, useState } from 'react';
import { RefreshCw, Pause, Play } from 'lucide-react';
import { YoutubeIcon, InstagramIcon } from '@/components/BrandIcons';
import { Button } from '@/components/untitledui/base/buttons/button';
import { Card, Chip, PageSkeleton, EmptyState } from '@/components/ui';

export default function Overview() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState(null);
  const [ytBusy, setYtBusy] = useState(false);
  const [igBusy, setIgBusy] = useState(false);
  const [actionErr, setActionErr] = useState('');

  const load = (fresh = false) => {
    if (fresh) setRefreshing(true);
    return fetch('/api/overview' + (fresh ? '?fresh=1' : ''))
      .then((r) => r.json())
      .then((ov) => {
        setData(ov);
        setErr(false);
        if (fresh) setRefreshedAt(new Date());
      })
      .catch(() => setErr(true))
      .finally(() => setRefreshing(false));
  };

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
  if (!data) return <PageSkeleton />;

  const active = (data.channels || []).filter((c) => c.active);
  const ytAllPaused = active.length > 0 && active.every((c) => c.flowPaused);
  const ytActiveCount = active.filter((c) => !c.flowPaused).length;

  const igChannels = active.filter((c) => c.igEnabled);
  const igAllPaused = igChannels.length > 0 && igChannels.every((c) => c.igPaused);
  const igActiveCount = igChannels.filter((c) => !c.igPaused).length;

  const toggleAllYt = async (on) => {
    setYtBusy(true);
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
    setYtBusy(false);
  };

  const toggleAllIg = async (on) => {
    setIgBusy(true);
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
    setIgBusy(false);
  };

  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-7">
        <div>
          <h1 className="font-display text-display-md font-semibold tracking-tight text-fg-primary leading-tight text-balance">
            {greet}, Asim
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {refreshedAt && !refreshing ? (
            <span className="text-[10.5px] text-faint tnum">
              updated {refreshedAt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
            </span>
          ) : null}
          <Button
            color="secondary"
            onClick={() => load(true)}
            isDisabled={refreshing}
            iconLeading={<RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        </div>
      </div>

      {actionErr ? (
        <p className="text-[12px] mb-4" style={{ color: 'var(--bad)' }}>{actionErr}</p>
      ) : null}

      <div className="grid md:grid-cols-2 gap-4">
        <Card className="p-5 flex items-center gap-4 flex-wrap" style={ytAllPaused ? { borderColor: '#f59e0b66' } : undefined}>
          <span
            className="flex items-center justify-center w-10 h-10 rounded-xl shrink-0"
            style={{ background: 'color-mix(in srgb, #ff4444 12%, transparent)', color: '#ff4444' }}
          >
            <YoutubeIcon size={18} />
          </span>
          <div className="flex-1 min-w-[200px]">
            <div className="flex items-center gap-2">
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
            isDisabled={ytBusy || !active.length}
            iconLeading={ytAllPaused ? <Play size={14} /> : <Pause size={14} />}
          >
            {ytBusy ? 'Working…' : ytAllPaused ? 'Resume all YT' : 'Pause all YT'}
          </Button>
        </Card>

        <Card className="p-5 flex items-center gap-4 flex-wrap" style={igAllPaused ? { borderColor: '#f59e0b66' } : undefined}>
          <span
            className="flex items-center justify-center w-10 h-10 rounded-xl shrink-0"
            style={{ background: 'color-mix(in srgb, #ec4899 12%, transparent)', color: '#ec4899' }}
          >
            <InstagramIcon size={18} />
          </span>
          <div className="flex-1 min-w-[200px]">
            <div className="flex items-center gap-2">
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
            isDisabled={igBusy || !igChannels.length}
            iconLeading={igAllPaused ? <Play size={14} /> : <Pause size={14} />}
          >
            {igBusy ? 'Working…' : igAllPaused ? 'Resume all IG' : 'Pause all IG'}
          </Button>
        </Card>
      </div>
    </div>
  );
}
