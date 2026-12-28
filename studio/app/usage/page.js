'use client';
import { useEffect, useState } from 'react';
import {
  Gauge,
  KeyRound,
  RefreshCw,
  Clock,
  CircleAlert,
  Info,
} from 'lucide-react';
import {
  YoutubeIcon,
  GeminiIcon,
  GroqIcon,
  PixabayIcon,
  CloudflareIcon,
  DailyDevIcon,
  MistralIcon,
} from '@/components/BrandIcons';
import { Button } from '@/components/untitledui/base/buttons/button';
import { Card, Chip, PageHeader, PageSkeleton, Progress, BrandMark } from '@/components/ui';
import { formatPkDateTime } from '@/lib/utils';

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

function formatResetCountdown(minutes) {
  const m = Math.max(0, Number(minutes || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function statusMeta(status) {
  if (status === 'quota') return { tone: 'bad', label: 'QUOTA HIT' };
  if (status === 'warn') return { tone: 'warn', label: 'ISSUE' };
  if (status === 'ok') return { tone: 'ok', label: 'OK' };
  return { tone: 'plain', label: 'IDLE' };
}

const PROVIDER_BADGES = {
  gemini: { Icon: GeminiIcon, color: '#60A5FA' },
  groq: { Icon: GroqIcon, color: '#F55036' },
  pixabay: { Icon: PixabayIcon, color: '#00AB6B' },
  cloudflare: { Icon: CloudflareIcon, color: '#F38020' },
  dailydev: { Icon: DailyDevIcon, color: '#CE3DF3' },
  mistral: { Icon: MistralIcon, color: '#FA520F' },
};

function ProviderIconBox({ provider }) {
  const entry = PROVIDER_BADGES[provider] || { Icon: KeyRound, color: 'var(--accent)' };
  const { Icon, color } = entry;
  return (
    <span
      className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
      style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color }}
    >
      <Icon size={15} />
    </span>
  );
}

function ChannelLogos({ slugs = [], channelMap = {} }) {
  const list = (slugs || []).map((s) => channelMap[s]).filter(Boolean);
  if (!list.length) return null;
  return (
    <div className="flex items-center gap-1 shrink-0">
      {list.map((ch) => (
        ch.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={ch.slug}
            src={ch.avatar}
            alt={ch.label}
            title={ch.label}
            className="w-7 h-7 rounded-full object-cover border border-line shrink-0"
          />
        ) : (
          <span key={ch.slug} title={ch.label} className="inline-flex">
            <BrandMark short={ch.short} accent={ch.accent} size={20} />
          </span>
        )
      ))}
    </div>
  );
}

function QuotaMeter({ k }) {
  const last = k.lastUsed;
  const isShortRolling = k.provider === 'pixabay' || k.provider === 'groq';
  const windowCleared = k.resetText === 'Window cleared';
  const hasLiveHeader = !isShortRolling && !windowCleared && last && last.rateLimitRemaining != null && last.rateLimitLimit != null && last.rateLimitLimit > 0;
  if (hasLiveHeader) {
    const used = Math.max(0, last.rateLimitLimit - last.rateLimitRemaining);
    const pct = Math.min(100, Math.round((used / last.rateLimitLimit) * 100));
    const color = pct >= 90 ? 'var(--bad)' : pct >= 70 ? 'var(--warn)' : 'var(--ok)';
    return (
      <div>
        <div className="flex items-center justify-between text-[12px] mb-2 tnum">
          <span className="text-muted">Quota used</span>
          <span className="font-semibold text-ink">
            {fmt(used)} / {fmt(last.rateLimitLimit)}
          </span>
        </div>
        <Progress pct={pct} color={color} />
        <p className="text-[11.5px] text-faint mt-2.5 tnum">
          Calls today: {fmt(k.callsToday)}{k.resetText ? ` · ${k.resetText}` : ''}
        </p>
      </div>
    );
  }

  if (k.ttsDailyLimit) {
    const pct = Math.min(100, Math.round((k.ttsCallsToday / k.ttsDailyLimit) * 100));
    const color = pct >= 90 ? 'var(--bad)' : pct >= 70 ? 'var(--warn)' : 'var(--accent)';
    return (
      <div>
        <div className="flex items-center justify-between text-[12px] mb-2 tnum">
          <span className="text-muted">Voice quota today</span>
          <span className="font-semibold text-ink">
            {fmt(k.ttsCallsToday)} / {fmt(k.ttsDailyLimit)}
          </span>
        </div>
        <Progress pct={pct} color={color} />
        <p className="text-[11.5px] text-faint mt-2.5 tnum">
          Calls today: {fmt(k.callsToday)}{k.resetText ? ` · ${k.resetText}` : ''}
        </p>
      </div>
    );
  }

  if (k.window30Limit && !windowCleared) {
    const pct = Math.min(100, Math.round((k.calls30d / k.window30Limit) * 100));
    const color = pct >= 90 ? 'var(--bad)' : pct >= 75 ? 'var(--warn)' : 'var(--ok)';
    return (
      <div>
        <div className="flex items-center justify-between text-[12px] mb-2 tnum">
          <span className="text-muted">30-day quota used</span>
          <span className="font-semibold text-ink">
            {fmt(k.calls30d)} / {fmt(k.window30Limit)}
          </span>
        </div>
        <Progress pct={pct} color={color} />
        <p className="text-[11.5px] text-faint mt-2.5 tnum">
          Calls today: {fmt(k.callsToday)}{k.resetText ? ` · ${k.resetText}` : ''}
        </p>
      </div>
    );
  }

  if (Array.isArray(k.callsByChannel) && k.callsByChannel.length) {
    return (
      <div>
        {k.callsByChannel.map((entry) => (
          <div key={entry.label} className="flex items-center justify-between text-[12px] py-0.5 tnum">
            <span className="text-muted">Calls today ({entry.label})</span>
            <span className="font-semibold text-ink">{fmt(entry.callsToday)}</span>
          </div>
        ))}
        {k.resetText ? (
          <p className="text-[11.5px] text-faint mt-2 tnum">{k.resetText}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between text-[12px] py-1 tnum">
        <span className="text-muted">Calls today</span>
        <span className="font-semibold text-ink">{fmt(k.callsToday)}</span>
      </div>
      {k.resetText ? (
        <p className="text-[11.5px] text-faint mt-2 tnum">{k.resetText}</p>
      ) : null}
    </div>
  );
}

function YouTubeQuotaCard({ title, yt, slugs = [], channelMap = {} }) {
  if (!yt) return null;
  const pct = Math.min(100, Math.round((yt.usedUnits / yt.dailyLimit) * 100));
  const color = yt.quotaHit || pct >= 90 ? 'var(--bad)' : pct >= 70 ? 'var(--warn)' : 'var(--ok)';
  const tone = yt.quotaHit ? 'bad' : pct >= 80 ? 'warn' : 'ok';
  const label = yt.quotaHit ? 'QUOTA HIT' : pct >= 80 ? 'HIGH' : 'OK';
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5 mb-4">
        <div className="flex items-center gap-3 min-w-0 flex-1 basis-[210px]">
          <span
            className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0"
            style={{ background: 'color-mix(in srgb, #ff4444 14%, transparent)', color: '#ff4444' }}
          >
            <YoutubeIcon size={17} />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-bold text-ink leading-snug">{title}</h2>
            <p className="text-[11.5px] text-muted mt-1.5 flex items-center gap-1.5 tnum">
              <Clock size={11} className="shrink-0" /> Resets {yt.resetPkt} (in {formatResetCountdown(yt.minutesUntilReset)})
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 shrink-0 ml-auto">
          <ChannelLogos slugs={slugs} channelMap={channelMap} />
          <Chip tone={tone} dot>{label}</Chip>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 text-[12px] mb-1.5 tnum">
        <span className="text-muted">Quota used today</span>
        <span className="font-semibold text-ink">
          {fmt(yt.usedUnits)} / {fmt(yt.dailyLimit)} units
        </span>
      </div>
      <Progress pct={pct} color={color} />
    </Card>
  );
}

export default function UsageDashboard() {
  const [data, setData] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');

  const load = (manual = false) => {
    if (manual) setRefreshing(true);
    setErr('');
    return fetch('/api/usage', { cache: 'no-store' })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
        setData(d);
      })
      .catch((e) => setErr(String(e.message || e).slice(0, 180)))
      .finally(() => setRefreshing(false));
  };

  useEffect(() => {
    load(false);
  }, []);

  if (!data && !err) return <PageSkeleton variant="usage" />;

  const yt = data?.youtube;
  const ytTiny = data?.youtubeTinyWhys;
  const sharedSlugs = ['everstoke', 'ankahi-tareekh', 'diffday'];

  return (
    <div>
      <PageHeader icon={Gauge} title="Quota & Keys">
        <div className="flex flex-row sm:flex-col items-center sm:items-end justify-between sm:justify-start gap-2 w-full sm:w-auto">
          <Button
            color="secondary"
            onClick={() => load(true)}
            isDisabled={refreshing}
            iconLeading={<RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
          {data?.generatedAt ? (
            <span className="text-[11px] text-faint tnum">
              Last updated: {formatPkDateTime(data.generatedAt)}
            </span>
          ) : null}
        </div>
      </PageHeader>

      {err ? (
        <Card className="mb-5">
          <div className="px-5 py-5 flex items-center gap-3">
            <CircleAlert size={18} style={{ color: 'var(--bad)' }} className="shrink-0" />
            <div>
              <p className="text-[13px] font-semibold text-ink">Quota dashboard unavailable</p>
              <p className="text-[12px] text-muted mt-0.5 font-mono break-all">{err}</p>
            </div>
          </div>
        </Card>
      ) : null}

      {data?.dbError ? (
        <Card className="mb-5">
          <div className="px-5 py-4 flex items-center gap-3">
            <Info size={16} style={{ color: 'var(--warn)' }} className="shrink-0" />
            <p className="text-[12px] text-muted font-mono">{data.dbError}</p>
          </div>
        </Card>
      ) : null}

      {yt || ytTiny ? (
        <div className={ytTiny ? 'grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6' : 'mb-6'}>
          <YouTubeQuotaCard title="YouTube Daily Quota" yt={yt} slugs={sharedSlugs} channelMap={data.channels} />
          <YouTubeQuotaCard title="YouTube Daily Quota — Tiny Whys" yt={ytTiny} slugs={['tiny-whys']} channelMap={data.channels} />
        </div>
      ) : null}

      {data?.keys?.length ? (
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <KeyRound size={15} className="text-muted" />
            <h2 className="section-title">API Keys</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.keys.map((k) => {
              const st = statusMeta(k.status);
              return (
                <Card key={k.keyName} hover className="p-4 sm:p-5">
                  <div className="flex flex-wrap items-start sm:items-center justify-between gap-x-2 gap-y-2.5 mb-4">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1 basis-[200px]">
                      <ProviderIconBox provider={k.provider} />
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                        <h3 className="font-display text-[14px] font-bold text-ink leading-snug break-words">{k.label}</h3>
                        {k.masked ? (
                          <span className="text-[10.5px] font-mono text-faint shrink-0">{k.masked}</span>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 ml-auto">
                      <ChannelLogos slugs={k.channels} channelMap={data.channels} />
                      <Chip tone={st.tone} dot={st.tone !== 'plain'}>{st.label}</Chip>
                    </div>
                  </div>

                  <QuotaMeter k={k} />
                </Card>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
