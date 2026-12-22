import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Layers,
  MapPin,
  Sparkles,
  Syringe,
  X,
} from 'lucide-react';
import type { DoseLog, InjectionZoneId, MassUnit, Protocol, Route } from '../types';
import { calculateReconstitution, formatNumber } from '../utils/calculations';
import { computeBatchTimestamps } from '../utils/schedule';
import { parseDatetimeLocal } from '../utils/validation';
import {
  computeZoneStates,
  formatRelativeRecency,
  getRecommendedSite,
  INJECTION_ZONES,
  ZONE_MAP,
  zoneSupportsRoutes,
} from '../utils/sites';
import { AnatomicalSvg, STATUS_COLORS } from './AnatomicalSvg';

export interface BatchLogEntry {
  protocol: Protocol;
  doseAmount: number;
  doseUnit: MassUnit;
  syringeUnits: number;
  volumeMl: number;
  siteId: InjectionZoneId;
  timestamp: string;
  slotIndex?: number;
  /** Scheduled date fulfilled by a dose deferred from an earlier day. */
  scheduledDateKey?: string;
  /** An extra dose outside the schedule (never counts toward a scheduled slot). */
  unscheduled?: boolean;
  notes?: string;
}

/** One dose chosen on the Today's Doses checklist for logging together. */
export interface BatchLogItem {
  key: string;
  kind: 'scheduled' | 'extra';
  protocol: Protocol;
  label: string;
  slotIndex?: number;
  /** Set for doses deferred here from an earlier day. */
  scheduledDateKey?: string;
}

interface BatchLogSheetProps {
  items: BatchLogItem[] | null;
  logs: DoseLog[];
  disabledSites: InjectionZoneId[];
  /** Close the sheet and return to selecting doses (selection is kept). */
  onBack: () => void;
  onConfirm: (entries: BatchLogEntry[]) => void;
}

interface DoseDraft {
  doseAmount: string;
  doseUnit: MassUnit;
}

function toDatetimeLocalValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const ROUTE_ORDER: Route[] = ['SubQ', 'IM'];

/**
 * Confirm step for logging several doses chosen on the checklist: one shared injection site,
 * administration time and notes, with optional per-dose amount changes. Mounted only while
 * open so a background sync refresh never resets in-progress edits.
 */
export const BatchLogSheet: React.FC<BatchLogSheetProps> = ({ items, ...rest }) => {
  if (!items || items.length === 0) return null;
  // A different set of doses starts a fresh form, so per-dose drafts always match the items
  return <BatchLogSheetForm key={items.map((i) => i.key).join('|')} items={items} {...rest} />;
};

const BatchLogSheetForm: React.FC<BatchLogSheetProps & { items: BatchLogItem[] }> = ({
  items,
  logs,
  disabledSites,
  onBack,
  onConfirm,
}) => {
  const [openedAt] = useState(() => new Date());
  const [drafts, setDrafts] = useState<Record<string, DoseDraft>>(() =>
    Object.fromEntries(
      items.map((item) => [
        item.key,
        { doseAmount: String(item.protocol.doseAmount), doseUnit: item.protocol.doseUnit },
      ])
    )
  );
  const [editingKeys, setEditingKeys] = useState<Set<string>>(() => new Set());
  // One injection site for every dose in the batch. null = follow the recommendation,
  // which suits the routes of every dose until the user picks a site.
  const [chosenSiteId, setChosenSiteId] = useState<InjectionZoneId | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [mapViewSide, setMapViewSide] = useState<'front' | 'back'>('front');
  const [timestampLocal, setTimestampLocal] = useState<string>(() =>
    toDatetimeLocalValue(openedAt)
  );
  const [sharedNotes, setSharedNotes] = useState<string>('');
  const dialogRef = useRef<HTMLDivElement>(null);

  // Move focus into the sheet while it is open, and give it back to whatever opened it
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  const zoneStates = useMemo(
    () => computeZoneStates(logs, disabledSites),
    [logs, disabledSites]
  );

  const evaluatedRows = useMemo(
    () =>
      items.map((item) => {
        const draft = drafts[item.key] ?? {
          doseAmount: String(item.protocol.doseAmount),
          doseUnit: item.protocol.doseUnit,
        };
        const parsedDose = parseFloat(draft.doseAmount) || 0;
        const isDefault =
          parsedDose === item.protocol.doseAmount && draft.doseUnit === item.protocol.doseUnit;
        if (isDefault) {
          return {
            item,
            draft,
            isDefault,
            valid: parsedDose > 0,
            parsedDose,
            syringeUnits: item.protocol.syringeUnits,
            volumeMl: item.protocol.volumeMl,
          };
        }
        const calc = calculateReconstitution({
          vialQuantity: item.protocol.vialQuantityMg,
          vialUnit: 'mg',
          bacWaterMl: item.protocol.bacWaterMl,
          desiredDose: parsedDose,
          doseUnit: draft.doseUnit,
          syringeSize: item.protocol.syringeSize,
        });
        return {
          item,
          draft,
          isDefault,
          valid: calc.valid && parsedDose > 0,
          parsedDose,
          syringeUnits: Number(calc.syringeUnits.toFixed(2)),
          volumeMl: Number(calc.volumeToDrawMl.toFixed(4)),
        };
      }),
    [items, drafts]
  );

  const selectedRoutes = ROUTE_ORDER.filter((route) =>
    items.some((item) => item.protocol.route === route)
  );
  const recommended = getRecommendedSite(logs, disabledSites, selectedRoutes);
  const recommendedSuitsRoutes =
    recommended !== null && zoneSupportsRoutes(recommended.meta.id, selectedRoutes);
  const siteId: InjectionZoneId = chosenSiteId ?? recommended?.meta.id ?? 'abd-lu';
  const siteSuitsRoutes = zoneSupportsRoutes(siteId, selectedRoutes);
  const selectedZoneState = zoneStates[siteId];
  const dosesValid = evaluatedRows.every((r) => r.valid);
  const parsedTime = timestampLocal ? parseDatetimeLocal(timestampLocal) : null;
  const timeInvalid = timestampLocal !== '' && parsedTime === null;
  const canSubmit = dosesValid && siteSuitsRoutes && !timeInvalid;
  const count = items.length;
  const doseWord = count === 1 ? 'Dose' : 'Doses';

  const updateDraft = (key: string, patch: Partial<DoseDraft>) => {
    setDrafts((prev) => {
      const item = items.find((i) => i.key === key);
      const current = prev[key] ??
        (item
          ? { doseAmount: String(item.protocol.doseAmount), doseUnit: item.protocol.doseUnit }
          : { doseAmount: '', doseUnit: 'mcg' as MassUnit });
      return { ...prev, [key]: { ...current, ...patch } };
    });
  };

  const toggleEditing = (key: string) => {
    setEditingKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const chooseSite = (nextId: InjectionZoneId) => {
    setChosenSiteId(nextId);
    const v = ZONE_MAP[nextId]?.view;
    if (v === 'back') setMapViewSide('back');
    else if (v === 'front') setMapViewSide('front');
  };

  const toggleMap = () => {
    setShowMap((open) => {
      if (!open) setMapViewSide(ZONE_MAP[siteId]?.view === 'back' ? 'back' : 'front');
      return !open;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const baseTime = parsedTime ?? new Date();
    const noteText = sharedNotes.trim() || undefined;
    const timestamps = computeBatchTimestamps(baseTime, evaluatedRows.length);

    onConfirm(
      evaluatedRows.map((r, idx) => ({
        protocol: r.item.protocol,
        doseAmount: r.parsedDose,
        doseUnit: r.draft.doseUnit,
        syringeUnits: r.syringeUnits,
        volumeMl: r.volumeMl,
        siteId,
        timestamp: timestamps[idx],
        slotIndex: r.item.slotIndex,
        scheduledDateKey: r.item.scheduledDateKey,
        ...(r.item.kind === 'extra' ? { unscheduled: true } : {}),
        notes: noteText,
      }))
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onBack();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-sheet-title"
        className="outline-none w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 flex items-center justify-center">
              <Layers className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            </div>
            <div>
              <h2
                id="batch-sheet-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Log {count} {doseWord}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {count === 1
                  ? 'Choose the injection site and time.'
                  : 'All of these doses go in the same injection site.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to dose selection"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Chosen doses */}
          <ul
            aria-label="Doses to log"
            className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800"
          >
            {evaluatedRows.map(({ item, draft, valid, syringeUnits, parsedDose, isDefault }) => {
              const isEditing = editingKeys.has(item.key);
              return (
                <li key={item.key} data-batch-item={item.key} className="px-3.5 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.protocol.color }}
                      />
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.protocol.name}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-medium shrink-0 ${
                          item.kind === 'extra'
                            ? 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {item.label}
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">{item.protocol.route}</span>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-mono text-xs font-semibold text-teal-700 dark:text-teal-300 flex items-center gap-1">
                        <Syringe className="w-3.5 h-3.5" />
                        {valid
                          ? `${formatNumber(parsedDose, 3)} ${draft.doseUnit} · ${formatNumber(syringeUnits, 1)} IU`
                          : '—'}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleEditing(item.key)}
                        aria-expanded={isEditing}
                        aria-label={`Change dose for ${item.protocol.name} ${item.label}`}
                        className="text-[11px] font-semibold text-slate-500 hover:text-teal-700 dark:hover:text-teal-300 hover:underline cursor-pointer"
                      >
                        {isEditing ? 'Done' : isDefault ? 'Change dose' : 'Changed'}
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="flex items-center gap-2 pl-4.5">
                      <div className="w-full sm:w-56 flex rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
                        <input
                          type="number"
                          min="0.001"
                          step="any"
                          autoFocus
                          value={draft.doseAmount}
                          onChange={(e) => updateDraft(item.key, { doseAmount: e.target.value })}
                          aria-label={`${item.protocol.name} dose amount`}
                          className="w-full px-2.5 py-1.5 bg-transparent font-mono text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                        <select
                          value={draft.doseUnit}
                          onChange={(e) =>
                            updateDraft(item.key, { doseUnit: e.target.value as MassUnit })
                          }
                          aria-label={`${item.protocol.name} dose unit`}
                          className="px-2 bg-slate-50 dark:bg-slate-800 border-l border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
                        >
                          <option value="mcg">mcg</option>
                          <option value="mg">mg</option>
                        </select>
                      </div>
                      {!isDefault && (
                        <button
                          type="button"
                          onClick={() =>
                            updateDraft(item.key, {
                              doseAmount: String(item.protocol.doseAmount),
                              doseUnit: item.protocol.doseUnit,
                            })
                          }
                          className="text-[11px] font-semibold text-slate-500 hover:text-teal-700 hover:underline cursor-pointer shrink-0"
                        >
                          Reset to {item.protocol.doseAmount} {item.protocol.doseUnit}
                        </button>
                      )}
                    </div>
                  )}
                  {!valid && (
                    <p role="alert" className="text-[11px] font-medium text-rose-600 dark:text-rose-400 pl-4.5">
                      Enter a dose amount above zero.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          {/* Shared Injection Site */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="batch-site"
                className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Injection Site{count > 1 ? ` (all ${count} doses)` : ''}
              </label>
              {chosenSiteId && recommendedSuitsRoutes && recommended && chosenSiteId !== recommended.meta.id && (
                <button
                  type="button"
                  onClick={() => setChosenSiteId(null)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" /> Use recommended ({recommended.meta.shortLabel})
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <select
                id="batch-site"
                value={siteId}
                onChange={(e) => chooseSite(e.target.value as InjectionZoneId)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              >
                {INJECTION_ZONES.map((z) => {
                  const st = zoneStates[z.id];
                  const suits = zoneSupportsRoutes(z.id, selectedRoutes);
                  const tag =
                    st.status === 'ready'
                      ? 'Ready'
                      : st.status === 'recent'
                        ? 'Recent'
                        : st.status === 'avoid'
                          ? 'Avoid <72h'
                          : 'Disabled';
                  return (
                    <option key={z.id} value={z.id} disabled={!suits && z.id !== siteId}>
                      {z.label} — {tag} ({formatRelativeRecency(st)})
                      {!suits ? ` · ${z.routes.join('/')} only` : ''}
                    </option>
                  );
                })}
              </select>
              <button
                id="btn-batch-site-map"
                type="button"
                onClick={toggleMap}
                aria-expanded={showMap}
                title={showMap ? 'Hide Body Map' : 'Pick site on Body Map'}
                className={`inline-flex items-center gap-1 px-3 py-2 rounded-xl border text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                  showMap
                    ? 'border-teal-600 bg-teal-600 text-white'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-teal-500 hover:text-teal-700 dark:hover:text-teal-300'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Body Map</span>
              </button>
            </div>

            {showMap && (
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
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
              </div>
            )}

            {selectedZoneState && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate flex items-center gap-1.5">
                    {selectedZoneState.meta.label}
                    {recommendedSuitsRoutes && recommended?.meta.id === siteId && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/60 text-[10px] font-semibold text-teal-700 dark:text-teal-300">
                        <Sparkles className="w-2.5 h-2.5" /> Recommended
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Last used: {formatRelativeRecency(selectedZoneState)}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 ${
                    STATUS_COLORS[selectedZoneState.status].badge
                  }`}
                >
                  {STATUS_COLORS[selectedZoneState.status].label}
                </span>
              </div>
            )}

            {!siteSuitsRoutes && (
              <p
                role="alert"
                className="flex items-start gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                {ZONE_MAP[siteId]?.label ?? 'This site'} can&apos;t be used for{' '}
                {selectedRoutes.filter((r) => !ZONE_MAP[siteId]?.routes.includes(r)).join(' or ')}{' '}
                doses. Pick a site that suits every selected dose.
              </p>
            )}
          </div>

          {/* Shared Timestamp & Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="space-y-1.5">
              <label
                htmlFor="batch-timestamp"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Administration Time
              </label>
              <input
                id="batch-timestamp"
                type="datetime-local"
                value={timestampLocal}
                onChange={(e) => setTimestampLocal(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
              {timeInvalid && (
                <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  Enter a valid date and time.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="batch-notes"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Shared Notes (Optional)
              </label>
              <input
                id="batch-notes"
                type="text"
                value={sharedNotes}
                onChange={(e) => setSharedNotes(e.target.value)}
                placeholder="e.g., Morning fasted stack"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
            <button
              id="btn-confirm-batch-log"
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4" />
              Log {count} {doseWord}
              {selectedZoneState && siteSuitsRoutes ? ` at ${selectedZoneState.meta.shortLabel}` : ''}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
