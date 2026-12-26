'use client';
import { useEffect, useState } from 'react';
import {
  TrendingUp,
  Users,
  Scissors,
  Film,
  Globe,
  RefreshCw,
} from 'lucide-react';
import { Card, CardHead, PageHeader, PageSkeleton, Segmented } from '@/components/ui';
import { fmt } from '@/lib/utils';
import { Button } from '@/components/untitledui/base/buttons/button';

const GENDER_NAME = {
  female: 'Women',
  male: 'Men',
  user_specified: 'Other',
  gender_female: 'Women',
  gender_male: 'Men',
  gender_user_specified: 'Other',
};

const formatAge = (k) => String(k || '').replace(/^age/, '').replace(/-$/, '+');

const regionNames = typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
const formatCountry = (code) => {
  try {
    return (regionNames && code ? regionNames.of(String(code).toUpperCase()) : null) || code;
  } catch {
    return code;
  }
};

export default function Analytics() {
  const [data, setData] = useState(null);
  const [sel, setSel] = useState('all');
  const [real, setReal] = useState(null);
  const [realErr, setRealErr] = useState(false);

  useEffect(() => {
    fetch('/api/overview').then((r) => r.json()).then(setData).catch(() => setData({ channels: [] }));
  }, []);

  const load = (fresh = false) => {
    setReal(null);
    setRealErr(false);
    const q = fresh ? '&fresh=1' : '';
    fetch('/api/analytics?slug=' + encodeURIComponent(sel) + q)
      .then((r) => r.json())
      .then((d) => (d && !d.error ? setReal(d) : setRealErr(true)))
      .catch(() => setRealErr(true));
  };

  useEffect(() => {
    load();
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <PageSkeleton />;

  const active = (data.channels || []).filter((c) => c.active);
  const selChannel = sel === 'all' ? null : active.find((c) => c.slug === sel);
  const splitTotal = (real?.split?.shortsViews || 0) + (real?.split?.longViews || 0);
  const shortPct = splitTotal ? Math.round((real.split.shortsViews / splitTotal) * 100) : 0;
  const genders = [...(real?.audience?.gender || [])].sort((a, b) => (b.pct || 0) - (a.pct || 0));
  const ages = [...(real?.audience?.age || [])].sort((a, b) => a.key.localeCompare(b.key));
  const maxAgePct = Math.max(...ages.map((a) => a.pct || 0), 1);

  return (
    <div>
      <PageHeader
        icon={TrendingUp}
        title="Analytics"
        sub={sel === 'all' ? 'All channels · last 28 days' : `${selChannel?.label || sel} · last 28 days`}
      />

      <div className="mb-5 flex items-center gap-3 flex-wrap">
        <Segmented
          options={[
            { value: 'all', label: 'All channels' },
            ...active.map((c) => ({ value: c.slug, label: c.label || c.slug })),
          ]}
          value={sel}
          onChange={setSel}
        />
        <Button color="secondary" onClick={() => load(true)} iconLeading={<RefreshCw size={16} />}>
          Refresh
        </Button>
      </div>

      {/* Format split + Audience breakdowns */}
      <div className="grid lg:grid-cols-3 gap-4 mb-5">
        <Card>
          <CardHead title="Shorts vs long-form" sub="Views in the last 28 days" icon={Scissors} />
          <div className="px-5 pb-5">
            {realErr ? (
              <p className="text-[12px] text-faint py-6 text-center">Analytics data unavailable right now — try Refresh.</p>
            ) : !real ? (
              <div className="py-4 space-y-2.5">{[...Array(3)].map((_, i) => <div key={i} className="skeleton h-4" />)}</div>
            ) : splitTotal ? (
              <>
                <div className="flex h-3.5 rounded-full overflow-hidden border border-line mb-3">
                  <div style={{ width: shortPct + '%', background: 'var(--accent)' }} />
                  <div style={{ width: 100 - shortPct + '%', background: 'var(--info)' }} />
                </div>
                <div className="space-y-2 text-[12px]">
                  <p className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-muted"><Scissors size={13} /> Shorts</span>
                    <span className="tnum font-bold text-ink">{fmt(real.split.shortsViews)} · {shortPct}%</span>
                  </p>
                  <p className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-muted"><Film size={13} /> Long-form</span>
                    <span className="tnum font-bold text-ink">{fmt(real.split.longViews)} · {100 - shortPct}%</span>
                  </p>
                </div>
              </>
            ) : (
              <p className="text-[12px] text-faint py-6 text-center">No views in this period yet.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHead title="Top countries" sub="Where the 28-day views came from" icon={Globe} />
          <div className="px-5 pb-5 space-y-2">
            {realErr ? (
              <p className="text-[12px] text-faint py-6 text-center">Unavailable right now.</p>
            ) : !real ? (
              <div className="py-2 space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-4" />)}</div>
            ) : (real?.audience?.countries || []).length ? (
              real.audience.countries.slice(0, 6).map((c) => {
                const max = real.audience.countries[0]?.views || 1;
                return (
                  <div key={c.key}>
                    <div className="flex justify-between text-[12px] mb-0.5">
                      <span className="text-muted">{formatCountry(c.key)}</span>
                      <span className="tnum font-semibold text-ink">{fmt(c.views)}</span>
                    </div>
                    <div className="h-1.5 rounded-full" style={{ background: 'var(--surface-2)' }}>
                      <div className="h-full rounded-full" style={{ width: Math.max(3, (c.views / max) * 100) + '%', background: 'var(--accent)' }} />
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="text-[12px] text-faint py-4 text-center">No audience data yet.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHead title="Who watches" sub="Age groups and gender, 28 days" icon={Users} />
          <div className="px-5 pb-5">
            {realErr ? (
              <p className="text-[12px] text-faint py-6 text-center">Unavailable right now.</p>
            ) : !real ? (
              <div className="py-2 space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-4" />)}</div>
            ) : genders.length || ages.length ? (
              <>
                <div className="flex flex-wrap gap-2 mb-3">
                  {genders.map((g) => (
                    <span key={g.key} className="inset-tile px-2.5 py-1.5 text-[11.5px] font-semibold text-ink">
                      {GENDER_NAME[g.key] || g.key}: {Math.round(g.pct || 0)}%
                    </span>
                  ))}
                </div>
                <div className="space-y-1.5">
                  {ages.slice(0, 7).map((a) => {
                    const pct = Number(a.pct || 0);
                    return (
                      <div key={a.key} className="flex items-center gap-2">
                        <span className="text-[11.5px] text-muted w-12 font-mono">{formatAge(a.key)}</span>
                        <div className="flex-1 h-1.5 rounded-full" style={{ background: 'var(--surface-2)' }}>
                          <div className="h-full rounded-full" style={{ width: Math.max(3, (pct / maxAgePct) * 100) + '%', background: 'var(--info)' }} />
                        </div>
                        <span className="text-[11px] tnum text-faint w-11 text-right">{pct.toFixed(1)}%</span>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <p className="text-[12px] text-faint py-4 text-center">No demographic data yet.</p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
