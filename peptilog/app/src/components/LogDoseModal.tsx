import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  List,
  MapPin,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Syringe,
  X,
} from 'lucide-react';
import type { DoseLog, InjectionZoneId, MassUnit, Protocol } from '../types';
import {
  computeZoneStates,
  formatRelativeRecency,
  getRecommendedSite,
  INJECTION_ZONES,
  ZONE_MAP,
  zoneSupportsRoutes,
} from '../utils/sites';
import { calculateReconstitution, formatNumber } from '../utils/calculations';
import { parseDatetimeLocal } from '../utils/validation';
import { AnatomicalSvg, STATUS_COLORS } from './AnatomicalSvg';

interface LogDoseModalProps {
  isOpen: boolean;
  onClose: () => void;
  protocol: Protocol | null;
  slotIndex?: number;
  slotLabel?: string;
  /** Scheduled date this dose fulfils, when logging a dose deferred from an earlier day. */
  scheduledDateKey?: string;
  logs: DoseLog[];
  disabledSites: InjectionZoneId[];
  onConfirm: (payload: {
    protocol: Protocol;
    doseAmount: number;
    doseUnit: MassUnit;
    syringeUnits: number;
    volumeMl: number;
    siteId: InjectionZoneId;
    timestamp: string;
    slotIndex?: number;
    scheduledDateKey?: string;
    notes?: string;
  }) => void;
}

function toDatetimeLocalValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type LogDoseFormProps = Omit<LogDoseModalProps, 'isOpen' | 'protocol'> & {
  protocol: Protocol;
};

/**
 * Mounts the form only while open so its draft state is initialized once per opening.
 * Background sync updates to logs/disabled sites must not reset in-progress edits.
 */
export const LogDoseModal: React.FC<LogDoseModalProps> = ({ isOpen, protocol, ...rest }) => {
  if (!isOpen || !protocol) return null;
  return (
    <LogDoseForm key={`${protocol.id}-${rest.scheduledDateKey ?? 'today'}-${rest.slotIndex ?? 'adhoc'}`} protocol={protocol} {...rest} />
  );
};

const LogDoseForm: React.FC<LogDoseFormProps> = ({
  onClose,
  protocol,
  slotIndex,
  slotLabel,
  scheduledDateKey,
  logs,
  disabledSites,
  onConfirm,
}) => {
  const [initialSite] = useState<InjectionZoneId>(
    () => getRecommendedSite(logs, disabledSites, protocol.route)?.meta.id ?? 'abd-lu'
  );
  const [siteId, setSiteId] = useState<InjectionZoneId>(initialSite);
  const [sitePickerMode, setSitePickerMode] = useState<'list' | 'map'>('list');
  const [mapViewSide, setMapViewSide] = useState<'front' | 'back'>(
    ZONE_MAP[initialSite]?.view === 'back' ? 'back' : 'front'
  );
  const [timestampLocal, setTimestampLocal] = useState<string>(() =>
    toDatetimeLocalValue(new Date())
  );
  const [notes, setNotes] = useState<string>('');
  const [useCustomDose, setUseCustomDose] = useState<boolean>(false);
  const [customDoseAmount, setCustomDoseAmount] = useState<string>(String(protocol.doseAmount));
  const [customDoseUnit, setCustomDoseUnit] = useState<MassUnit>(protocol.doseUnit);

  const zoneStates = useMemo(
    () => computeZoneStates(logs, disabledSites),
    [logs, disabledSites]
  );

  const recommended = useMemo(
    () => getRecommendedSite(logs, disabledSites, protocol.route),
    [logs, disabledSites, protocol]
  );

  const effectiveCalc = useMemo(() => {
    if (!useCustomDose) {
      return {
        valid: true,
        doseAmount: protocol.doseAmount,
        doseUnit: protocol.doseUnit,
        syringeUnits: protocol.syringeUnits,
        volumeMl: protocol.volumeMl,
        exceedsSyringe: protocol.volumeMl > protocol.syringeSize + 1e-6,
      };
    }
    const parsedDose = parseFloat(customDoseAmount) || 0;
    const calc = calculateReconstitution({
      vialQuantity: protocol.vialQuantityMg,
      vialUnit: 'mg',
      bacWaterMl: protocol.bacWaterMl,
      desiredDose: parsedDose,
      doseUnit: customDoseUnit,
      syringeSize: protocol.syringeSize,
    });
    return {
      valid: calc.valid && parsedDose > 0,
      doseAmount: parsedDose,
      doseUnit: customDoseUnit,
      syringeUnits: Number(calc.syringeUnits.toFixed(2)),
      volumeMl: Number(calc.volumeToDrawMl.toFixed(4)),
      exceedsSyringe: calc.exceedsSyringe,
    };
  }, [protocol, useCustomDose, customDoseAmount, customDoseUnit]);

  const selectedState = zoneStates[siteId];
  const siteSuitsRoute = zoneSupportsRoutes(siteId, [protocol.route]);
  const recommendedSuitsRoute =
    recommended !== null && zoneSupportsRoutes(recommended.meta.id, [protocol.route]);
  const parsedTime = timestampLocal ? parseDatetimeLocal(timestampLocal) : null;
  const timeInvalid = timestampLocal !== '' && parsedTime === null;
  const canSubmit = effectiveCalc.valid && siteSuitsRoute && !timeInvalid;

  const chooseSite = (nextId: InjectionZoneId) => {
    setSiteId(nextId);
    if (ZONE_MAP[nextId]?.view === 'back') setMapViewSide('back');
    else if (ZONE_MAP[nextId]?.view === 'front') setMapViewSide('front');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const dt = parsedTime ?? new Date();
    onConfirm({
      protocol,
      doseAmount: effectiveCalc.doseAmount,
      doseUnit: effectiveCalc.doseUnit,
      syringeUnits: effectiveCalc.syringeUnits,
      volumeMl: effectiveCalc.volumeMl,
      siteId,
      timestamp: dt.toISOString(),
      slotIndex,
      scheduledDateKey,
      notes: notes.trim() || undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <span
              className="w-3 h-3 rounded-full"
              style={{ backgroundColor: protocol.color }}
            />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Log Dose · {protocol.name}
              </h2>
              {slotLabel && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{slotLabel}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Dose summary & Custom Dose Toggle */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <Syringe className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                <span className="font-semibold">
                  {effectiveCalc.valid ? `${formatNumber(effectiveCalc.doseAmount, 2)} ${effectiveCalc.doseUnit}` : 'Invalid dose'}
                </span>
                <span className="text-slate-400">·</span>
                <span>{protocol.route}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span
                  className={`font-mono text-xs font-semibold ${
                    effectiveCalc.exceedsSyringe
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-teal-700 dark:text-teal-300'
                  }`}
                >
                  {effectiveCalc.valid
                    ? `${formatNumber(effectiveCalc.syringeUnits, 1)} IU (${formatNumber(effectiveCalc.volumeMl, 3)} mL)`
                    : '—'}
                </span>
                <button
                  id="btn-toggle-custom-dose"
                  type="button"
                  onClick={() => {
                    if (useCustomDose) {
                      setUseCustomDose(false);
                      setCustomDoseAmount(String(protocol.doseAmount));
                      setCustomDoseUnit(protocol.doseUnit);
                    } else {
                      setUseCustomDose(true);
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                    useCustomDose
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-teal-500'
                  }`}
                >
                  {useCustomDose ? (
                    <>
                      <RotateCcw className="w-3 h-3" /> Default
                    </>
                  ) : (
                    <>
                      <SlidersHorizontal className="w-3 h-3" /> Custom
                    </>
                  )}
                </button>
              </div>
            </div>

            {useCustomDose && (
              <div className="p-3.5 rounded-xl border border-teal-200/80 dark:border-teal-800/60 bg-teal-50/40 dark:bg-teal-950/20 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="log-custom-dose"
                    className="text-xs font-semibold uppercase tracking-wider text-teal-800 dark:text-teal-300"
                  >
                    Custom Dose Amount
                  </label>
                  <div className="flex items-center gap-1">
                    {[0.5, 0.75, 1.5, 2].map((mult) => (
                      <button
                        key={mult}
                        type="button"
                        onClick={() => {
                          setCustomDoseUnit(protocol.doseUnit);
                          setCustomDoseAmount(String(Number((protocol.doseAmount * mult).toFixed(4))));
                        }}
                        className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:border-teal-500 cursor-pointer"
                      >
                        {mult}×
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 overflow-hidden">
                  <input
                    id="log-custom-dose"
                    type="number"
                    min="0.001"
                    step="any"
                    required
                    value={customDoseAmount}
                    onChange={(e) => setCustomDoseAmount(e.target.value)}
                    placeholder={String(protocol.doseAmount)}
                    className="w-full px-3 py-2 bg-transparent font-mono text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                  <div className="flex border-l border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-1 gap-1">
                    {(['mcg', 'mg'] as MassUnit[]).map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setCustomDoseUnit(u)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          customDoseUnit === u
                            ? 'bg-teal-600 text-white'
                            : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                        }`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                </div>

                {effectiveCalc.valid && effectiveCalc.exceedsSyringe && (
                  <p className="flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Draw ({formatNumber(effectiveCalc.volumeMl, 3)} mL) exceeds this protocol&apos;s {protocol.syringeSize.toFixed(1)} mL syringe.
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Injection Site */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label htmlFor="log-site" className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Injection Site
                </label>
                {recommendedSuitsRoute && recommended && siteId === recommended.meta.id && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                    <Sparkles className="w-3 h-3" /> Recommended
                  </span>
                )}
              </div>

              {/* List / Body Map Toggle */}
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
                <button
                  id="btn-site-mode-list"
                  type="button"
                  onClick={() => setSitePickerMode('list')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    sitePickerMode === 'list'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  <List className="w-3 h-3" /> List
                </button>
                <button
                  id="btn-site-mode-map"
                  type="button"
                  onClick={() => {
                    setSitePickerMode('map');
                    const v = ZONE_MAP[siteId]?.view;
                    if (v === 'back') setMapViewSide('back');
                    else if (v === 'front') setMapViewSide('front');
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    sitePickerMode === 'map'
                      ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  <MapPin className="w-3 h-3" /> Body Map
                </button>
              </div>
            </div>

            {sitePickerMode === 'list' ? (
              <select
                id="log-site"
                value={siteId}
                onChange={(e) => chooseSite(e.target.value as InjectionZoneId)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              >
                {INJECTION_ZONES.map((z) => {
                  const st = zoneStates[z.id];
                  const statusTag =
                    st.status === 'ready'
                      ? 'Ready'
                      : st.status === 'recent'
                      ? 'Recent'
                      : st.status === 'avoid'
                      ? 'Avoid <72h'
                      : 'Disabled';
                  const suits = z.routes.includes(protocol.route);
                  return (
                    <option key={z.id} value={z.id} disabled={!suits && z.id !== siteId}>
                      {z.label} — {statusTag} ({formatRelativeRecency(st)})
                      {!suits ? ` · ${z.routes.join('/')} only` : ''}
                    </option>
                  );
                })}
              </select>
            ) : (
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
                {/* Front/Back Switcher + Legend */}
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
                    <button
                      type="button"
                      onClick={() => setMapViewSide('front')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                        mapViewSide === 'front'
                          ? 'bg-teal-600 text-white'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      Front
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapViewSide('back')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                        mapViewSide === 'back'
                          ? 'bg-teal-600 text-white'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      Back
                    </button>
                  </div>

                  <div className="flex items-center gap-2 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" /> Ready
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-amber-500" /> 3–7d
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-rose-500" /> &lt;72h
                    </span>
                  </div>
                </div>

                {/* Interactive Compact SVG */}
                <div className="flex justify-center">
                  <AnatomicalSvg
                    viewSide={mapViewSide}
                    zoneStates={zoneStates}
                    selectedZoneId={siteId}
                    recommendedZoneId={recommended?.meta.id}
                    onSelectZone={chooseSite}
                    className="w-full max-w-[205px] h-auto select-none"
                  />
                </div>

                {/* Selected Zone Readout */}
                {selectedState && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {selectedState.meta.label}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Last used: {formatRelativeRecency(selectedState)}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 ${
                        STATUS_COLORS[selectedState.status].badge
                      }`}
                    >
                      {STATUS_COLORS[selectedState.status].label}
                    </span>
                  </div>
                )}
              </div>
            )}

            {!siteSuitsRoute && (
              <div
                role="alert"
                className="flex flex-wrap items-start gap-x-2 gap-y-1 text-xs font-medium text-rose-600 dark:text-rose-400"
              >
                <span className="inline-flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                  {ZONE_MAP[siteId]?.label ?? 'This site'} can&apos;t be used for {protocol.route} injections.
                </span>
                {recommendedSuitsRoute && recommended && (
                  <button
                    type="button"
                    onClick={() => chooseSite(recommended.meta.id)}
                    className="font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                  >
                    Use recommended ({recommended.meta.shortLabel})
                  </button>
                )}
                {!recommendedSuitsRoute && (
                  <span className="text-slate-500 dark:text-slate-400">
                    Enable a compatible site on the Body Map to log this route.
                  </span>
                )}
              </div>
            )}

            {siteSuitsRoute && selectedState?.status === 'avoid' && (
              <p className="text-xs text-rose-600 dark:text-rose-400">
                Heads up: this site was used {formatRelativeRecency(selectedState)} (&lt;72 hours ago). Consider rotating to a green zone.
              </p>
            )}
          </div>

          {/* Timestamp */}
          <div className="space-y-1.5">
            <label htmlFor="log-timestamp" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Administration Time
            </label>
            <input
              id="log-timestamp"
              type="datetime-local"
              value={timestampLocal}
              onChange={(e) => setTimestampLocal(e.target.value)}
              aria-invalid={timeInvalid}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
            {timeInvalid && (
              <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                Enter a valid date and time.
              </p>
            )}
          </div>

          {/* Notes */}
          <div className="space-y-1.5">
            <label htmlFor="log-notes" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Notes (Optional)
            </label>
            <textarea
              id="log-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Fasting state, site reaction, sleep quality, side effects..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              id="btn-confirm-log-dose"
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4" />
              Confirm &amp; Log
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
