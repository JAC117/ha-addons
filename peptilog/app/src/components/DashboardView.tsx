import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck2,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  Flame,
  FlaskConical,
  ListChecks,
  Package,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SkipForward,
  Sparkles,
  Syringe,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  DoseAdjustment,
  DoseLog,
  InjectionZoneId,
  InventoryItem,
  Protocol,
  VialRecord,
} from '../types';
import type { SkipDoseTarget } from './SkipDoseModal';
import { BatchLogSheet, type BatchLogEntry, type BatchLogItem } from './BatchLogSheet';
import { formatNumber } from '../utils/calculations';
import { getBackupVialSummary } from '../utils/reconstitution';
import {
  computeAdherenceStreak,
  formatRelativeDayTime,
  formatScheduleLabel,
  formatScheduledDayLabel,
  getDailyChecklist,
  getUpcomingSchedule,
  getVialStatus,
  isChecklistItemDue,
  parseLocalDateKey,
  RECONSTITUTION_MAX_DAYS,
  toLocalDateKey,
  type ChecklistItem,
} from '../utils/schedule';
import { getRecommendedSite, ZONE_MAP } from '../utils/sites';
import { useCurrentDate } from '../utils/useCurrentDate';

/**
 * A native checkbox drawn as a circle so ticking matches the checklist's status circles:
 * an empty ring when unticked, a filled teal circle with a check mark when ticked.
 */
const CircleCheckbox: React.FC<{
  checked: boolean;
  onChange: () => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <span className="relative mt-0.5 w-5 h-5 shrink-0">
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      aria-label={label}
      className="peer appearance-none block w-5 h-5 rounded-full border-2 border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 checked:bg-teal-600 checked:border-teal-600 dark:checked:bg-teal-500 dark:checked:border-teal-500 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500"
    />
    <Check
      aria-hidden="true"
      strokeWidth={3.5}
      className="pointer-events-none absolute inset-0 m-auto w-3 h-3 text-white opacity-0 peer-checked:opacity-100 transition-opacity"
    />
  </span>
);

interface DashboardViewProps {
  protocols: Protocol[];
  logs: DoseLog[];
  inventory: InventoryItem[];
  vialHistory: VialRecord[];
  doseAdjustments: DoseAdjustment[];
  disabledSites: InjectionZoneId[];
  onOpenNewProtocol: () => void;
  onEditProtocol: (protocol: Protocol) => void;
  onDeleteProtocol: (id: string) => void;
  onToggleProtocolActive: (id: string) => void;
  onOpenReconstitute: (protocolId: string) => void;
  onOpenVialHistory: (protocolId: string) => void;
  onOpenLogModal: (
    protocol: Protocol,
    slotIndex?: number,
    slotLabel?: string,
    scheduledDateKey?: string
  ) => void;
  onOpenSkipDialog: (target: SkipDoseTarget) => void;
  onUndoDoseAdjustment: (adjustmentId: string) => void;
  onConfirmBatch: (entries: BatchLogEntry[]) => void;
  onNavigateToSites: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  protocols,
  logs,
  inventory,
  vialHistory,
  doseAdjustments,
  disabledSites,
  onOpenNewProtocol,
  onEditProtocol,
  onDeleteProtocol,
  onToggleProtocolActive,
  onOpenReconstitute,
  onOpenVialHistory,
  onOpenLogModal,
  onOpenSkipDialog,
  onUndoDoseAdjustment,
  onConfirmBatch,
  onNavigateToSites,
}) => {
  const today = useCurrentDate();
  const todayKey = toLocalDateKey(today);

  const visibleProtocols = useMemo(
    () => protocols.filter((p) => !p.deletedAt),
    [protocols]
  );

  const checklist = useMemo(
    () => getDailyChecklist(visibleProtocols, logs, doseAdjustments, todayKey),
    [visibleProtocols, logs, doseAdjustments, todayKey]
  );

  // Doses still expected today (logged, pending, or deferred to later today). Additional doses
  // (extras, or doses beyond the schedule) are listed but aren't part of the day's schedule.
  const dueToday = checklist.filter(
    (item) => !item.additionalDose && (item.status === 'logged' || isChecklistItemDue(item))
  );
  const additionalToday = checklist.filter((item) => item.additionalDose).length;
  const completedToday = dueToday.filter((item) => item.status === 'logged').length;
  const remainingToday = dueToday.length - completedToday;
  const skippedToday = checklist.filter((item) => item.status === 'skipped').length;
  const deferredAwayToday = checklist.filter((item) => item.deferredAway).length;
  const todaySummaryExtras = [
    skippedToday > 0 ? `${skippedToday} skipped` : null,
    deferredAwayToday > 0 ? `${deferredAwayToday} deferred` : null,
    additionalToday > 0 ? `${additionalToday} additional` : null,
  ].filter(Boolean);

  const { streakDays, adherence30d } = useMemo(
    () => computeAdherenceStreak(visibleProtocols, logs, today, doseAdjustments),
    [visibleProtocols, logs, today, doseAdjustments]
  );

  const slotLabelFor = (item: ChecklistItem) =>
    item.carriedOver
      ? `${item.slotLabel} · from ${formatScheduledDayLabel(item.scheduledDateKey, todayKey)}`
      : item.slotLabel;

  const toSkipTarget = (item: ChecklistItem): SkipDoseTarget => ({
    protocol: item.protocol,
    slotIndex: item.slotIndex,
    slotLabel: slotLabelFor(item),
    scheduledDateKey: item.scheduledDateKey,
    adjustment: item.adjustment,
  });

  // Select several doses on the checklist and log them together at one injection site
  const [selecting, setSelecting] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [extraProtocolIds, setExtraProtocolIds] = useState<string[]>([]);
  const [extraMenuOpen, setExtraMenuOpen] = useState(false);
  const [sheetItems, setSheetItems] = useState<BatchLogItem[] | null>(null);
  const [upcomingDaysAhead, setUpcomingDaysAhead] = useState<7 | 14 | 30>(7);
  const [upcomingExpanded, setUpcomingExpanded] = useState(true);

  const upcomingSchedule = useMemo(
    () =>
      getUpcomingSchedule(
        visibleProtocols,
        logs,
        doseAdjustments,
        todayKey,
        upcomingDaysAhead
      ),
    [visibleProtocols, logs, doseAdjustments, todayKey, upcomingDaysAhead]
  );
  const upcomingTotalDoses = useMemo(
    () => upcomingSchedule.reduce((sum, day) => sum + day.items.length, 0),
    [upcomingSchedule]
  );

  const slotKeyOf = (item: ChecklistItem) =>
    `${item.protocol.id}|${item.scheduledDateKey}|${item.slotIndex}`;
  const extraKeyOf = (protocolId: string) => `extra|${protocolId}`;

  const dueItems = checklist.filter(isChecklistItemDue);
  const activeProtocols = visibleProtocols.filter((p) => p.active);
  const extraProtocols = extraProtocolIds
    .map((id) => activeProtocols.find((p) => p.id === id))
    .filter((p): p is Protocol => Boolean(p));
  const availableExtras = activeProtocols.filter((p) => !extraProtocolIds.includes(p.id));
  // Only keys that are still selectable count (a dose may be logged on another device meanwhile)
  const selectableKeys = [
    ...dueItems.map(slotKeyOf),
    ...extraProtocols.map((p) => extraKeyOf(p.id)),
  ];
  const selectedCount = selectableKeys.filter((k) => selectedKeys.has(k)).length;
  const allSelected = selectableKeys.length > 0 && selectedCount === selectableKeys.length;
  const canStartSelecting = dueItems.length > 0 || activeProtocols.length > 0;

  const startSelecting = () => {
    setSelectedKeys(new Set(dueItems.map(slotKeyOf)));
    setExtraProtocolIds([]);
    setExtraMenuOpen(false);
    setSelecting(true);
  };

  const stopSelecting = () => {
    setSelecting(false);
    setSelectedKeys(new Set());
    setExtraProtocolIds([]);
    setExtraMenuOpen(false);
    setSheetItems(null);
  };

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const addExtraDose = (protocolId: string) => {
    setExtraProtocolIds((prev) => (prev.includes(protocolId) ? prev : [...prev, protocolId]));
    setSelectedKeys((prev) => new Set(prev).add(extraKeyOf(protocolId)));
    setExtraMenuOpen(false);
  };

  const removeExtraDose = (protocolId: string) => {
    setExtraProtocolIds((prev) => prev.filter((id) => id !== protocolId));
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      next.delete(extraKeyOf(protocolId));
      return next;
    });
  };

  const openBatchSheet = () => {
    if (sheetItems) return; // already open
    const items: BatchLogItem[] = [
      ...dueItems
        .filter((item) => selectedKeys.has(slotKeyOf(item)))
        .map((item) => ({
          key: slotKeyOf(item),
          kind: 'scheduled' as const,
          protocol: item.protocol,
          label: slotLabelFor(item),
          slotIndex: item.slotIndex,
          scheduledDateKey: item.carriedOver ? item.scheduledDateKey : undefined,
        })),
      ...extraProtocols
        .filter((p) => selectedKeys.has(extraKeyOf(p.id)))
        .map((p) => ({
          key: extraKeyOf(p.id),
          kind: 'extra' as const,
          protocol: p,
          label: 'Extra dose',
        })),
    ];
    if (items.length > 0) setSheetItems(items);
  };

  const handleConfirmBatch = (entries: BatchLogEntry[]) => {
    onConfirmBatch(entries);
    stopSelecting();
  };

  // Escape leaves selection (the confirm sheet handles Escape itself while open)
  useEffect(() => {
    if (!selecting || sheetItems) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelecting(false);
        setSelectedKeys(new Set());
        setExtraProtocolIds([]);
        setExtraMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selecting, sheetItems]);

  const nextSite = useMemo(
    () => getRecommendedSite(logs, disabledSites),
    [logs, disabledSites]
  );

  const backupByProtocolId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getBackupVialSummary>>();
    for (const p of visibleProtocols) {
      map.set(p.id, getBackupVialSummary(inventory, p.name, todayKey));
    }
    return map;
  }, [visibleProtocols, inventory, todayKey]);

  const vialCountByProtocolId = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of vialHistory) {
      if (v.protocolId) map.set(v.protocolId, (map.get(v.protocolId) ?? 0) + 1);
    }
    return map;
  }, [vialHistory]);

  const vialAlerts = useMemo(() => {
    const alerts: Array<{
      protocol: Protocol;
      reason: string;
      stockNote: string;
      severity: 'warn' | 'danger';
    }> = [];
    for (const p of visibleProtocols) {
      if (!p.active) continue;
      const vs = getVialStatus(p, todayKey);
      const backup = backupByProtocolId.get(p.id);
      const stockNote =
        backup && backup.count > 0
          ? `${backup.count} backup ${backup.count === 1 ? 'vial' : 'vials'} in Storage${
              backup.earliestExpiration ? ` (earliest exp ${backup.earliestExpiration})` : ''
            }`
          : 'No backup vials in Storage';
      if (vs.isExpired) {
        alerts.push({
          protocol: p,
          reason: `Vial reconstituted ${vs.vialAgeDays} days ago (>${RECONSTITUTION_MAX_DAYS}-day guideline).`,
          stockNote,
          severity: 'danger',
        });
      }
      if (vs.isLow) {
        alerts.push({
          protocol: p,
          reason: `Low vial: ${vs.remainingDoses} ${vs.remainingDoses === 1 ? 'dose' : 'doses'} (${formatNumber(p.remainingMg, 2)} mg) left.`,
          stockNote,
          severity: 'warn',
        });
      }
    }
    return alerts;
  }, [visibleProtocols, todayKey, backupByProtocolId]);

  const formattedDate = today.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  return (
    <>
    {/* While the confirm sheet is open, everything behind it is inert (not focusable or clickable) */}
    <div className={`space-y-6 ${selecting ? 'pb-24' : ''}`} inert={Boolean(sheetItems)}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Active Protocols &amp; Daily Checklist
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {formattedDate}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            id="btn-new-protocol"
            type="button"
            onClick={onOpenNewProtocol}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            New Protocol
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Today&apos;s Doses</span>
            <CalendarCheck2 className="w-4 h-4 text-teal-600 dark:text-teal-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {completedToday}
            <span className="text-sm font-medium text-slate-400"> / {dueToday.length}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {[
              checklist.length === 0
                ? 'No doses scheduled today'
                : dueToday.length === 0
                  ? 'Nothing left to take today'
                  : remainingToday === 0
                    ? 'All scheduled doses logged'
                    : `${remainingToday} remaining today`,
              ...todaySummaryExtras,
            ].join(' · ')}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Adherence Streak</span>
            <Flame className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {streakDays}
            <span className="text-xs font-medium text-slate-400 ml-1">days</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            30-day rate: <span className="font-mono font-semibold text-slate-600 dark:text-slate-300">{adherence30d}%</span>
          </div>
        </div>

        <div
          onClick={onNavigateToSites}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500/60 rounded-2xl p-4 shadow-xs cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Next Best Site</span>
            <Sparkles className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {nextSite ? nextSite.meta.shortLabel : 'None enabled'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 truncate">
            {nextSite ? nextSite.meta.label : 'Enable zones in Body Map'}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Vial Alerts</span>
            <AlertTriangle className={`w-4 h-4 ${vialAlerts.length > 0 ? 'text-rose-500' : 'text-slate-400'}`} />
          </div>
          <div className={`mt-2 font-mono text-2xl font-bold tabular-nums ${vialAlerts.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {vialAlerts.length}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {vialAlerts.length > 0 ? 'Action recommended' : 'All vials fresh & stocked'}
          </div>
        </div>
      </div>

      {/* Vial Inventory & Expiration Alerts */}
      {vialAlerts.length > 0 && (
        <div className="space-y-2">
          {vialAlerts.map((alert, idx) => (
            <div
              key={`${alert.protocol.id}-${idx}`}
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
                alert.severity === 'danger'
                  ? 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70 text-rose-800 dark:text-rose-200'
                  : 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-200'
              }`}
            >
              <div className="flex items-start sm:items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
                <div>
                  <span className="font-semibold">{alert.protocol.name}:</span> {alert.reason}{' '}
                  <span className="opacity-80">{alert.stockNote}.</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenReconstitute(alert.protocol.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-current/20 font-semibold hover:bg-white dark:hover:bg-slate-900 transition-colors shrink-0 self-start sm:self-auto cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Log New Vial
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Today's Doses Checklist */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Today&apos;s Doses
          </h2>
          {selecting ? (
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold text-teal-700 dark:text-teal-300">
                {selectedCount} selected
              </span>
              {selectableKeys.length > 0 && (
                <button
                  id="btn-select-all"
                  type="button"
                  onClick={() =>
                    setSelectedKeys(allSelected ? new Set() : new Set(selectableKeys))
                  }
                  className="font-semibold text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-300 hover:underline cursor-pointer"
                >
                  {allSelected ? 'Select none' : 'Select all'}
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-slate-400">
                {completedToday}/{dueToday.length} completed
              </span>
              {canStartSelecting && (
                <button
                  id="btn-select-doses"
                  type="button"
                  onClick={startSelecting}
                  title="Select several doses to log together at one injection site"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <ListChecks className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  Select doses
                </button>
              )}
            </div>
          )}
        </div>
        {selecting && (
          <p className="-mt-2 mb-4 text-xs text-slate-500 dark:text-slate-400">
            Tick the doses you&apos;re taking now. They&apos;ll be logged together at one injection site.
          </p>
        )}

        {checklist.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No doses scheduled for today. Create an active protocol or enjoy your rest day.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {checklist.map((item) => {
              const { status } = item;
              const isDone = status === 'logged';
              const isSkipped = status === 'skipped';
              const isDeferred = status === 'deferred';
              const isMuted = isSkipped || item.deferredAway;
              const deferredUntil =
                item.adjustment?.deferredUntil ? new Date(item.adjustment.deferredUntil) : null;
              const deferralDue = isDeferred && deferredUntil !== null && deferredUntil <= today;
              const slotKey = slotKeyOf(item);
              const slotLabel = slotLabelFor(item);
              const selectable = selecting && isChecklistItemDue(item);
              const checked = selectable && selectedKeys.has(slotKey);
              const RowTag = selectable ? 'label' : 'div';
              return (
                <RowTag
                  key={slotKey}
                  data-slot-key={slotKey}
                  data-slot-status={item.deferredAway ? 'deferred-away' : status}
                  className={`py-3.5 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    selectable ? 'cursor-pointer' : ''
                  } ${selecting && !selectable ? 'opacity-50' : ''}`}
                >
                  <div className={`flex items-start gap-3 ${isMuted ? 'opacity-70' : ''}`}>
                    {selectable ? (
                      <CircleCheckbox
                        checked={checked}
                        onChange={() => toggleKey(slotKey)}
                        label={`Select ${item.protocol.name} ${slotLabel}`}
                      />
                    ) : (
                    <div
                      className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                        isDone
                          ? 'bg-emerald-500 text-white'
                          : isSkipped
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
                            : isDeferred
                              ? 'bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400'
                              : 'border-2 border-slate-300 dark:border-slate-600'
                      }`}
                    >
                      {isDone && <CheckCircle2 className="w-3.5 h-3.5" />}
                      {isSkipped && <SkipForward className="w-3 h-3" />}
                      {isDeferred && <Clock className="w-3 h-3" />}
                    </div>
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-semibold ${
                            isDone
                              ? 'line-through text-slate-400 dark:text-slate-500'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {item.protocol.name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                            item.additionalDose
                              ? 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300'
                              : item.carriedOver
                                ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {slotLabel}
                        </span>
                        {item.protocolDeleted && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                            Removed protocol
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 font-mono text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                          {item.logged
                            ? `${item.logged.doseAmount} ${item.logged.doseUnit} · ${formatNumber(item.logged.syringeUnits, 1)} IU`
                            : `${item.protocol.doseAmount} ${item.protocol.doseUnit} · ${formatNumber(item.protocol.syringeUnits, 1)} IU`}
                        </span>
                        <span className="text-[11px] text-slate-400">{item.protocol.route}</span>
                      </div>

                      {isDone && item.logged ? (
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-x-2">
                          <span>
                            Logged at{' '}
                            <span className="font-mono">
                              {new Date(item.logged.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </span>
                          <span>·</span>
                          <span>Site: {ZONE_MAP[item.logged.siteId]?.label ?? item.logged.siteId}</span>
                        </div>
                      ) : isSkipped || isDeferred ? (
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-x-2">
                          {isSkipped ? (
                            <span className="text-amber-700 dark:text-amber-300 font-medium">
                              Skipped{item.adjustment?.reason ? ` · ${item.adjustment.reason}` : ''}
                            </span>
                          ) : (
                            <span
                              className={`font-medium ${
                                deferralDue
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-sky-700 dark:text-sky-300'
                              }`}
                            >
                              {item.deferredAway ? 'Deferred to ' : deferralDue ? 'Due since ' : 'Deferred until '}
                              {deferredUntil && formatRelativeDayTime(deferredUntil, today)}
                            </span>
                          )}
                          {item.adjustment && !selecting && (
                            <>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => onUndoDoseAdjustment(item.adjustment!.id)}
                                className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-300 hover:underline cursor-pointer"
                                aria-label={`Undo ${isSkipped ? 'skip' : 'defer'} for ${item.protocol.name} ${slotLabel}`}
                              >
                                <Undo2 className="w-3 h-3" /> Undo
                              </button>
                            </>
                          )}
                        </div>
                      ) : (
                        item.protocol.notes && (
                          <div className="text-xs text-slate-400 mt-0.5 line-clamp-1">
                            {item.protocol.notes}
                          </div>
                        )
                      )}
                    </div>
                  </div>

                  {isDone ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold self-start sm:self-auto">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Logged
                    </span>
                  ) : isSkipped ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-xs font-semibold self-start sm:self-auto">
                      <SkipForward className="w-3.5 h-3.5" /> Skipped
                    </span>
                  ) : selecting ? null : (
                    <div className="flex items-center gap-2 self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => onOpenSkipDialog(toSkipTarget(item))}
                        aria-label={`${item.deferredAway ? 'Change deferral for' : 'Skip or defer'} ${item.protocol.name} ${slotLabel}`}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-amber-500 text-slate-600 dark:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {item.deferredAway ? (
                          <>
                            <Clock className="w-3.5 h-3.5" /> Change
                          </>
                        ) : (
                          <>
                            <SkipForward className="w-3.5 h-3.5" /> Skip
                          </>
                        )}
                      </button>
                      {!item.deferredAway && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenLogModal(
                              item.protocol,
                              item.slotIndex,
                              slotLabel,
                              item.carriedOver ? item.scheduledDateKey : undefined
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                        >
                          <Syringe className="w-3.5 h-3.5" />
                          Log Dose
                        </button>
                      )}
                    </div>
                  )}
                </RowTag>
              );
            })}
          </div>
        )}

        {selecting && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
            {extraProtocols.map((p) => {
              const key = extraKeyOf(p.id);
              return (
                <div
                  key={key}
                  data-extra-protocol={p.id}
                  className="flex items-center justify-between gap-3"
                >
                  <label className="flex items-start gap-3 cursor-pointer min-w-0">
                    <CircleCheckbox
                      checked={selectedKeys.has(key)}
                      onChange={() => toggleKey(key)}
                      label={`Select extra ${p.name} dose`}
                    />
                    <span className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {p.name}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-violet-50 dark:bg-violet-950/50 text-[11px] font-medium text-violet-700 dark:text-violet-300 shrink-0">
                      Extra dose
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 font-mono text-[11px] font-semibold text-teal-700 dark:text-teal-300 shrink-0">
                      {p.doseAmount} {p.doseUnit} · {formatNumber(p.syringeUnits, 1)} IU
                    </span>
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => removeExtraDose(p.id)}
                    aria-label={`Remove extra ${p.name} dose`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              );
            })}

            {availableExtras.length > 0 && (
              <div className="space-y-2">
                <button
                  id="btn-add-extra-dose"
                  type="button"
                  onClick={() => setExtraMenuOpen((open) => !open)}
                  aria-expanded={extraMenuOpen}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add extra dose
                </button>
                {extraMenuOpen && (
                  <div
                    role="group"
                    aria-label="Add an unscheduled dose"
                    className="flex flex-wrap gap-2"
                  >
                    {availableExtras.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addExtraDose(p.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color }} />
                        {p.name}
                        <span className="font-mono text-slate-400">
                          {p.doseAmount} {p.doseUnit}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Floating action bar while selecting doses */}
      {selecting && (
        <div className="fixed inset-x-0 bottom-[4.5rem] md:bottom-6 z-40 px-4 pointer-events-none">
          <div
            role="region"
            aria-label="Selected doses"
            className="pointer-events-auto mx-auto max-w-lg flex items-center justify-between gap-3 rounded-2xl bg-slate-900 dark:bg-slate-800 border border-slate-800 dark:border-slate-700 text-white shadow-xl px-4 py-3"
          >
            <span className="text-sm font-semibold whitespace-nowrap">
              {selectedCount} selected
            </span>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                id="btn-cancel-select"
                type="button"
                onClick={stopSelecting}
                className="px-2.5 sm:px-3 py-2 rounded-xl text-sm font-semibold text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                id="btn-review-batch"
                type="button"
                onClick={openBatchSheet}
                disabled={selectedCount === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 disabled:bg-slate-600 disabled:text-slate-300 text-slate-950 text-sm font-semibold whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Syringe className="w-4 h-4" />
                Log {selectedCount} {selectedCount === 1 ? 'dose' : 'doses'}
              </button>
            </div>
          </div>
        </div>
      )}


      {/* Upcoming Scheduled Doses */}
      {activeProtocols.length > 0 && (
        <section
          id="upcoming-doses-section"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              id="btn-toggle-upcoming"
              type="button"
              onClick={() => setUpcomingExpanded((open) => !open)}
              aria-expanded={upcomingExpanded}
              className="inline-flex items-center gap-2 text-left cursor-pointer group"
            >
              <CalendarDays className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 group-hover:text-teal-700 dark:group-hover:text-teal-300 transition-colors">
                Upcoming Doses
              </h2>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                {upcomingTotalDoses} in next {upcomingDaysAhead}d
              </span>
              {upcomingExpanded ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
              {([7, 14, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    setUpcomingDaysAhead(days);
                    setUpcomingExpanded(true);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    upcomingDaysAhead === days
                      ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>
          </div>

          {upcomingExpanded && (
            <div className="mt-4">
              {upcomingSchedule.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400 py-3">
                  No doses scheduled in the next {upcomingDaysAhead} days.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto pr-1">
                  {upcomingSchedule.map((day) => {
                    const dayLabel = formatScheduledDayLabel(day.dateKey, todayKey);
                    const fullDate = parseLocalDateKey(day.dateKey).toLocaleDateString(undefined, {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                    });
                    return (
                      <div
                        key={day.dateKey}
                        className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4"
                      >
                        <div className="sm:w-36 shrink-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {dayLabel}
                          </div>
                          {dayLabel === 'Tomorrow' && (
                            <div className="text-[11px] text-slate-400">{fullDate}</div>
                          )}
                        </div>
                        <ul className="flex-1 space-y-1.5">
                          {day.items.map((item) => (
                            <li
                              key={`${item.protocol.id}|${item.scheduledDateKey}|${item.slotIndex}`}
                              className="flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: item.protocol.color }}
                                />
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  {item.protocol.name}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] ${
                                    item.carriedOver
                                      ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-medium'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  {item.slotLabel}
                                  {item.carriedOver &&
                                    ` · from ${formatScheduledDayLabel(item.scheduledDateKey, todayKey)}`}
                                </span>
                                <span className="text-[11px] text-slate-400">{item.protocol.route}</span>
                              </div>
                              <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 font-mono text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                                {item.protocol.doseAmount} {item.protocol.doseUnit} ·{' '}
                                {formatNumber(item.protocol.syringeUnits, 1)} IU
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Active Protocols Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Protocols &amp; Vial Inventory ({visibleProtocols.length})
          </h2>
        </div>

        {visibleProtocols.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-10 text-center space-y-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No peptide protocols configured yet.
            </p>
            <button
              type="button"
              onClick={onOpenNewProtocol}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Create Your First Protocol
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleProtocols.map((p) => {
              const vs = getVialStatus(p, todayKey);
              const backup = backupByProtocolId.get(p.id);
              const vialCount = vialCountByProtocolId.get(p.id) ?? 0;
              return (
                <div
                  key={p.id}
                  className={`bg-white dark:bg-slate-900 border rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4 transition-opacity ${
                    p.active
                      ? 'border-slate-200 dark:border-slate-800'
                      : 'border-slate-200/60 dark:border-slate-800/60 opacity-65'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: p.color }}
                        />
                        <div>
                          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                            {p.name}
                            {!p.active && (
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-500">
                                Paused
                              </span>
                            )}
                          </h3>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {formatScheduleLabel(p)} · {p.route}
                          </p>
                        </div>
                      </div>

                      <div className="text-right font-mono">
                        <div className="text-sm font-bold text-teal-700 dark:text-teal-300">
                          {p.doseAmount} {p.doseUnit}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {formatNumber(p.syringeUnits, 1)} IU ({formatNumber(p.volumeMl, 3)} mL)
                        </div>
                      </div>
                    </div>

                    {/* Vial Inventory Progress */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          Vial Inventory ({p.vialQuantityMg} mg / {p.bacWaterMl} mL BAC)
                        </span>
                        <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {vs.remainingDoses} / {vs.totalDoses} doses
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            vs.isLow ? 'bg-amber-500' : 'bg-teal-600'
                          }`}
                          style={{ width: `${vs.remainingPercent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-400">
                        <span className="font-mono">
                          {formatNumber(p.remainingMg, 2)} mg left
                          {p.activeBatchNumber ? ` · Lot ${p.activeBatchNumber}` : ''}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            vs.isExpired ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          Reconstituted {vs.vialAgeDays}d ago {vs.isExpired ? `(>${RECONSTITUTION_MAX_DAYS}d)` : ''}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${
                            backup && backup.count > 0
                              ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/70 text-sky-700 dark:text-sky-300'
                              : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <Package className="w-3 h-3" />
                          {backup && backup.count > 0
                            ? `${backup.count} backup ${backup.count === 1 ? 'vial' : 'vials'} in Storage`
                            : 'No backup stock'}
                        </span>
                        {vialCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onOpenVialHistory(p.id)}
                            className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300 hover:underline font-medium cursor-pointer"
                          >
                            <FlaskConical className="w-3 h-3" />
                            Vial history ({vialCount})
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenLogModal(p)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        <Syringe className="w-3.5 h-3.5" /> Log
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenReconstitute(p.id)}
                        title="Reconstitute a new vial, pull from Storage, and log to vial history"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" /> New Vial
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onToggleProtocolActive(p.id)}
                        title={p.active ? 'Pause protocol' : 'Resume protocol'}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {p.active ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditProtocol(p)}
                        title="Edit protocol"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteProtocol(p.id)}
                        title="Delete protocol"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>

      <BatchLogSheet
        items={sheetItems}
        logs={logs}
        disabledSites={disabledSites}
        onBack={() => setSheetItems(null)}
        onConfirm={handleConfirmBatch}
      />
    </>
  );
};
