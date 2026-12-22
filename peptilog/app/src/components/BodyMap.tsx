import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { DoseLog, InjectionZoneId, Route } from '../types';
import {
  computeZoneStates,
  formatRelativeRecency,
  getRecommendedSite,
  INJECTION_ZONES,
} from '../utils/sites';
import { useCurrentDate } from '../utils/useCurrentDate';
import { AnatomicalSvg, STATUS_COLORS } from './AnatomicalSvg';

interface BodyMapProps {
  logs: DoseLog[];
  disabledSites: InjectionZoneId[];
  onToggleDisableSite: (siteId: InjectionZoneId) => void;
}

export const BodyMap: React.FC<BodyMapProps> = ({
  logs,
  disabledSites,
  onToggleDisableSite,
}) => {
  const now = useCurrentDate();
  const [viewSide, setViewSide] = useState<'front' | 'back'>('front');
  const [routeFilter, setRouteFilter] = useState<'All' | Route>('All');
  const [selectedZoneId, setSelectedZoneId] = useState<InjectionZoneId>('abd-lu');

  const zoneStates = useMemo(
    () => computeZoneStates(logs, disabledSites, now),
    [logs, disabledSites, now]
  );

  const recommended = useMemo(
    () => getRecommendedSite(logs, disabledSites, routeFilter === 'All' ? undefined : routeFilter, now),
    [logs, disabledSites, routeFilter, now]
  );

  const selectedState = zoneStates[selectedZoneId];

  const statusCounts = useMemo(() => {
    const all = Object.values(zoneStates);
    return {
      ready: all.filter((z) => z.status === 'ready').length,
      recent: all.filter((z) => z.status === 'recent').length,
      avoid: all.filter((z) => z.status === 'avoid').length,
      disabled: all.filter((z) => z.status === 'disabled').length,
    };
  }, [zoneStates]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Injection Site Rotation Engine
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Interactive SubQ &amp; IM anatomical map tracking tissue recovery windows and recommending optimal sites.
          </p>
        </div>

        {/* Route Filter */}
        <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 self-start">
          {(['All', 'SubQ', 'IM'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRouteFilter(r)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                routeFilter === r
                  ? 'bg-teal-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {r === 'All' ? 'All Routes' : r}
            </button>
          ))}
        </div>
      </div>

      {/* Next Best Site Recommendation Banner */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5 text-teal-600 dark:text-teal-400" />
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              Next Best Recommended Site ({routeFilter === 'All' ? 'Any Route' : routeFilter})
            </div>
            {recommended ? (
              <>
                <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {recommended.meta.label}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>Region: {recommended.meta.region}</span>
                  <span>·</span>
                  <span>Routes: {recommended.meta.routes.join(' / ')}</span>
                  <span>·</span>
                  <span>
                    Last used:{' '}
                    <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                      {formatRelativeRecency(recommended)}
                    </span>
                  </span>
                </div>
              </>
            ) : (
              <div className="text-sm text-rose-600 dark:text-rose-400 mt-0.5">
                All injection sites are disabled. Re-enable at least one zone below.
              </div>
            )}
          </div>
        </div>

        {recommended && (
          <button
            type="button"
            onClick={() => {
              setSelectedZoneId(recommended.meta.id);
              if (recommended.meta.view === 'back') setViewSide('back');
              if (recommended.meta.view === 'front') setViewSide('front');
            }}
            className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors shrink-0 cursor-pointer"
          >
            Inspect on Map
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Interactive Anatomical Body Map */}
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-1">
              <button
                id="bodymap-view-front"
                type="button"
                onClick={() => setViewSide('front')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewSide === 'front'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
              >
                Front View
              </button>
              <button
                id="bodymap-view-back"
                type="button"
                onClick={() => setViewSide('back')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewSide === 'back'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
              >
                Back View
              </button>
            </div>

            <button
              type="button"
              onClick={() => setViewSide((v) => (v === 'front' ? 'back' : 'front'))}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-teal-600 dark:hover:text-teal-400 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Flip Body
            </button>
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              Ready ({statusCounts.ready})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
              3–7d ({statusCounts.recent})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              &lt;72h ({statusCounts.avoid})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-400" />
              Disabled ({statusCounts.disabled})
            </span>
          </div>

          {/* Anatomical SVG */}
          <div className="flex-1 flex items-center justify-center py-2">
            <AnatomicalSvg
              viewSide={viewSide}
              zoneStates={zoneStates}
              selectedZoneId={selectedZoneId}
              recommendedZoneId={recommended?.meta.id}
              onSelectZone={setSelectedZoneId}
              className="w-full max-w-[300px] h-auto select-none"
            />
          </div>
        </div>

        {/* Right: Zone Inspector & All Zones List */}
        <div className="lg:col-span-6 space-y-5">
          {/* Selected Zone Inspector */}
          {selectedState && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    {selectedState.meta.region} · {selectedState.meta.routes.join(' / ')}
                  </span>
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                    {selectedState.meta.label}
                  </h2>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${STATUS_COLORS[selectedState.status].badge}`}
                >
                  {STATUS_COLORS[selectedState.status].label}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> Last Used
                  </div>
                  <div className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {selectedState.lastUsed
                      ? selectedState.lastUsed.toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Never used'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {formatRelativeRecency(selectedState)}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" /> Historical Uses
                  </div>
                  <div className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {selectedState.useCount} {selectedState.useCount === 1 ? 'injection' : 'injections'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {selectedState.status === 'avoid' && selectedState.hoursSince !== null
                      ? `Wait ~${Math.ceil(72 - selectedState.hoursSince)}h for 72h recovery`
                      : 'Safe for rotation'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedState.disabled
                    ? 'Excluded from smart rotation recommendations.'
                    : 'Included in smart rotation recommendations.'}
                </span>
                <button
                  id="btn-toggle-zone-enabled"
                  type="button"
                  onClick={() => onToggleDisableSite(selectedState.meta.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    selectedState.disabled
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 hover:bg-teal-100'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {selectedState.disabled ? (
                    <>
                      <Eye className="w-3.5 h-3.5" /> Enable Zone
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5" /> Disable Zone
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Zone Directory Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200 mb-3">
              All Injection Zones ({INJECTION_ZONES.length})
            </h3>
            <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 pr-1">
              {INJECTION_ZONES.map((zone) => {
                const st = zoneStates[zone.id];
                const isSelected = selectedZoneId === zone.id;
                const isRec = recommended?.meta.id === zone.id;
                return (
                  <div
                    key={zone.id}
                    onClick={() => {
                      setSelectedZoneId(zone.id);
                      if (zone.view === 'back') setViewSide('back');
                      if (zone.view === 'front') setViewSide('front');
                    }}
                    className={`flex items-center justify-between py-2.5 px-2.5 rounded-lg cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-teal-50/70 dark:bg-teal-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: STATUS_COLORS[st.status].fill }}
                      />
                      <div className="truncate">
                        <div className="text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                          <span className="truncate">{zone.label}</span>
                          {isRec && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-teal-600 text-white text-[10px] font-semibold shrink-0">
                              <CheckCircle2 className="w-2.5 h-2.5" /> Best
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {formatRelativeRecency(st)} · {zone.routes.join('/')}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleDisableSite(zone.id);
                      }}
                      title={st.disabled ? 'Enable zone' : 'Disable zone'}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {st.disabled ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
