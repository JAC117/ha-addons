import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Flame,
  FlaskConical,
  RotateCcw,
  Search,
  SkipForward,
  Syringe,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DoseAdjustment,
  DoseLog,
  Protocol,
  ProtocolEvent,
  ProtocolEventType,
  Route,
  VialEndReason,
  VialRecord,
} from '../types';
import { formatNumber } from '../utils/calculations';
import { exportLogsAsIcs, exportScheduleAsIcs } from '../utils/calendar';
import { computeVialUsage } from '../utils/reconstitution';
import {
  computeAdherenceStreak,
  formatRelativeDayTime,
  formatScheduleLabel,
  formatScheduledDayLabel,
  getDailyChecklist,
  getLogScheduleDateKey,
  getScheduledSlotsForDate,
  getSlotStatus,
  isChecklistItemDue,
  parseLocalDateKey,
  RECONSTITUTION_MAX_DAYS,
  toLocalDateKey,
} from '../utils/schedule';
import { ZONE_MAP } from '../utils/sites';
import { exportVialHistoryAsCsv } from '../utils/storage';
import { useCurrentDate } from '../utils/useCurrentDate';

export type HistorySubTab = 'doses' | 'vials' | 'protocols';

interface HistoryViewProps {
  protocols: Protocol[];
  logs: DoseLog[];
  doseAdjustments: DoseAdjustment[];
  vialHistory: VialRecord[];
  protocolHistory: ProtocolEvent[];
  userName?: string;
  navRequest?: { tab: HistorySubTab; protocolId?: string; nonce: number } | null;
  onDeleteLog: (logId: string) => void;
  onEndVial: (vialId: string, endReason: VialEndReason) => void;
  onRestoreProtocol: (id: string, restoreActive: boolean) => void;
  onPermanentlyDeleteProtocol: (id: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const EVENT_TYPE_META: Record<
  ProtocolEventType,
  { label: string; badge: string }
> = {
  created: {
    label: 'Created',
    badge: 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800',
  },
  updated: {
    label: 'Edited',
    badge: 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  paused: {
    label: 'Paused',
    badge: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  resumed: {
    label: 'Resumed',
    badge: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  vial_reconstituted: {
    label: 'New Vial',
    badge: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  },
  deleted: {
    label: 'Deleted',
    badge: 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
  restored: {
    label: 'Restored',
    badge: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
};

const VIAL_END_LABELS: Record<VialEndReason | 'active', { label: string; badge: string }> = {
  active: {
    label: 'Active',
    badge: 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800',
  },
  finished: {
    label: 'Finished',
    badge: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  replaced: {
    label: 'Replaced',
    badge: 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  expired: {
    label: 'Expired',
    badge: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  discarded: {
    label: 'Discarded',
    badge: 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
};

export const HistoryView: React.FC<HistoryViewProps> = ({
  protocols,
  logs,
  doseAdjustments,
  vialHistory,
  protocolHistory,
  userName,
  navRequest,
  onDeleteLog,
  onEndVial,
  onRestoreProtocol,
  onPermanentlyDeleteProtocol,
}) => {
  const today = useCurrentDate();
  const todayKey = toLocalDateKey(today);

  const [subTab, setSubTab] = useState<HistorySubTab>('doses');
  const [viewMonth, setViewMonth] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1)
  );
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [vialFilter, setVialFilter] = useState<string | null>(null);
  const [routeFilter, setRouteFilter] = useState<'all' | Route>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Vials sub-tab filters
  const [vialProtocolFilter, setVialProtocolFilter] = useState<string>('all');
  const [vialStatusFilter, setVialStatusFilter] = useState<'all' | 'active' | VialEndReason>('all');
  const [vialSearchQuery, setVialSearchQuery] = useState<string>('');

  // Protocols sub-tab filters & permanent delete confirmation
  const [eventProtocolFilter, setEventProtocolFilter] = useState<string>('all');
  const [eventTypeFilter, setEventTypeFilter] = useState<'all' | ProtocolEventType>('all');
  const [confirmPermDeleteId, setConfirmPermDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!navRequest) return;
    setSubTab(navRequest.tab);
    if (navRequest.tab === 'vials' && navRequest.protocolId) {
      setVialProtocolFilter(navRequest.protocolId);
    }
  }, [navRequest]);

  const deletedProtocols = useMemo(
    () =>
      protocols
        .filter((p) => Boolean(p.deletedAt))
        .sort((a, b) => new Date(b.deletedAt!).getTime() - new Date(a.deletedAt!).getTime()),
    [protocols]
  );

  const { streakDays, adherence30d } = useMemo(
    () => computeAdherenceStreak(protocols, logs, today, doseAdjustments),
    [protocols, logs, today, doseAdjustments]
  );

  // Build calendar grid for viewMonth
  const calendarDays = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDow = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells: Array<{
      dateKey: string | null;
      dayNum?: number;
      scheduled: number;
      completed: number;
      skipped: number;
      futureDue: number;
      isFuture?: boolean;
      isToday?: boolean;
    }> = [];

    for (let i = 0; i < firstDow; i++) {
      cells.push({ dateKey: null, scheduled: 0, completed: 0, skipped: 0, futureDue: 0 });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      const key = toLocalDateKey(dt);
      const slots = getScheduledSlotsForDate(protocols, logs, key, doseAdjustments);
      const dayLogs = logs.filter((l) => getLogScheduleDateKey(l) === key);
      // Skipped doses are excluded from what was due that day
      const skipped = slots.filter((s) => getSlotStatus(s) === 'skipped').length;
      const scheduled = slots.length - skipped;
      // Count filled scheduled slots when scheduled > 0 so duplicate logs on one slot can't mask a missed slot;
      // on rest/unscheduled days, count any logs taken for that day.
      const loggedSlots = slots.filter((s) => Boolean(s.logged)).length;
      const completed = scheduled > 0 ? loggedSlots : dayLogs.length;
      const isFuture = key > todayKey;
      const isToday = key === todayKey;
      const futureDue = isFuture
        ? getDailyChecklist(protocols, logs, doseAdjustments, key).filter(
            (item) => !item.protocolDeleted && isChecklistItemDue(item)
          ).length
        : 0;

      cells.push({
        dateKey: key,
        dayNum: d,
        scheduled,
        completed,
        skipped,
        futureDue,
        isFuture,
        isToday,
      });
    }

    return cells;
  }, [viewMonth, protocols, logs, doseAdjustments, todayKey]);

  // Skipped and deferred doses for the selected day (including doses deferred to it from earlier days)
  const selectedDayAdjustedSlots = useMemo(() => {
    if (!selectedDayKey) return [];
    return getDailyChecklist(protocols, logs, doseAdjustments, selectedDayKey).filter(
      (item) => item.status === 'skipped' || item.status === 'deferred'
    );
  }, [selectedDayKey, protocols, logs, doseAdjustments]);

  // Future scheduled doses for the selected future calendar day (including carried-over deferrals)
  const selectedDayFutureSlots = useMemo(() => {
    if (!selectedDayKey || selectedDayKey <= todayKey) return [];
    return getDailyChecklist(protocols, logs, doseAdjustments, selectedDayKey).filter(
      (item) => !item.protocolDeleted && isChecklistItemDue(item)
    );
  }, [selectedDayKey, todayKey, protocols, logs, doseAdjustments]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...logs]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .filter((l) => {
        if (selectedDayKey && toLocalDateKey(new Date(l.timestamp)) !== selectedDayKey) {
          return false;
        }
        if (vialFilter && l.vialId !== vialFilter) {
          return false;
        }
        if (protocolFilter !== 'all' && l.protocolId !== protocolFilter) {
          return false;
        }
        if (routeFilter !== 'all' && l.route !== routeFilter) {
          return false;
        }
        if (q) {
          const siteLabel = (ZONE_MAP[l.siteId]?.label ?? l.siteId).toLowerCase();
          const haystack = `${l.protocolName} ${siteLabel} ${l.batchNumber ?? ''} ${l.notes ?? ''}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      });
  }, [logs, selectedDayKey, vialFilter, protocolFilter, routeFilter, searchQuery]);

  const filteredVials = useMemo(() => {
    const q = vialSearchQuery.trim().toLowerCase();
    return [...vialHistory]
      .sort((a, b) => new Date(b.reconstitutedAt).getTime() - new Date(a.reconstitutedAt).getTime())
      .filter((v) => {
        if (vialProtocolFilter !== 'all' && v.protocolId !== vialProtocolFilter) return false;
        const status: 'active' | VialEndReason = v.endedAt ? v.endReason ?? 'finished' : 'active';
        if (vialStatusFilter !== 'all' && status !== vialStatusFilter) return false;
        if (q) {
          const hay = `${v.protocolName} ${v.batchNumber ?? ''} ${v.vendor ?? ''} ${v.diluentName ?? ''} ${v.notes ?? ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [vialHistory, vialProtocolFilter, vialStatusFilter, vialSearchQuery]);

  const filteredProtocolEvents = useMemo(() => {
    return [...protocolHistory]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .filter((ev) => {
        if (eventProtocolFilter !== 'all' && ev.protocolId !== eventProtocolFilter) return false;
        if (eventTypeFilter !== 'all' && ev.type !== eventTypeFilter) return false;
        return true;
      });
  }, [protocolHistory, eventProtocolFilter, eventTypeFilter]);

  const activeVialFilterRecord = useMemo(
    () => (vialFilter ? vialHistory.find((v) => v.id === vialFilter) : undefined),
    [vialFilter, vialHistory]
  );

  const monthTitle = viewMonth.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const getCellStyle = (cell: (typeof calendarDays)[number]) => {
    if (!cell.dateKey) return '';
    if (cell.isFuture) {
      if (cell.futureDue > 0) {
        return 'bg-sky-500/10 dark:bg-sky-500/15 text-sky-900 dark:text-sky-200 border-sky-300/60 dark:border-sky-700/50';
      }
      return 'bg-slate-50/50 dark:bg-slate-800/20 text-slate-400 dark:text-slate-600 border-slate-100 dark:border-slate-800/60';
    }
    if (cell.completed > 0 && (cell.scheduled === 0 || cell.completed >= cell.scheduled)) {
      return 'bg-emerald-500/20 dark:bg-emerald-500/25 text-emerald-900 dark:text-emerald-200 border-emerald-400/50 dark:border-emerald-600/50 font-semibold';
    }
    if (cell.completed > 0 && cell.completed < cell.scheduled) {
      return 'bg-amber-500/20 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 border-amber-400/50 dark:border-amber-600/50 font-semibold';
    }
    if (cell.skipped > 0 && cell.scheduled === 0 && cell.completed === 0) {
      return 'bg-slate-100/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 border-dashed border-slate-300 dark:border-slate-600';
    }
    if (cell.scheduled > 0 && cell.completed === 0 && !cell.isToday) {
      return 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200 border-rose-300/60 dark:border-rose-700/50';
    }
    return 'bg-slate-50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-400 border-slate-200/70 dark:border-slate-800';
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            History &amp; Audit Log
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Review adherence, dose logs, reconstituted vial usage, and protocol changes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs">
            <Flame className="w-4 h-4 text-amber-500" />
            <span className="text-slate-500 dark:text-slate-400">Streak:</span>
            <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{streakDays}d</span>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">30d Adherence:</span>
            <span className="font-mono font-bold text-teal-700 dark:text-teal-300">{adherence30d}%</span>
          </div>
          <button
            type="button"
            onClick={() => exportScheduleAsIcs(protocols, userName, 60, doseAdjustments)}
            title="Export next 60 days of scheduled doses (.ics)"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <CalendarPlus className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            Schedule .ics
          </button>
          <button
            type="button"
            onClick={() => exportLogsAsIcs(logs, userName)}
            title="Export logged dose history (.ics)"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <CalendarPlus className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            Logs .ics
          </button>
        </div>
      </div>

      {/* Sub-tab Switcher */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 p-1 gap-1">
        {(
          [
            { id: 'doses', label: `Doses (${logs.length})`, icon: Syringe },
            { id: 'vials', label: `Vials (${vialHistory.length})`, icon: FlaskConical },
            {
              id: 'protocols',
              label:
                deletedProtocols.length > 0
                  ? `Protocols (${deletedProtocols.length} deleted)`
                  : 'Protocols',
              icon: Activity,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`history-tab-${tab.id}`}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                active
                  ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'doses' && (
        <>
          {/* Monthly Calendar Heatmap */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))
                  }
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 min-w-[140px] text-center">
                  {monthTitle}
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))
                  }
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-emerald-500/30 border border-emerald-500/60" /> Complete
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-amber-500/30 border border-amber-500/60" /> Partial
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-rose-500/25 border border-rose-500/60" /> Missed
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-slate-100 dark:bg-slate-800 border border-dashed border-slate-400" /> Skipped
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-sky-500/15 border border-sky-400/60" /> Scheduled
                </span>
                {selectedDayKey && (
                  <button
                    type="button"
                    onClick={() => setSelectedDayKey(null)}
                    className="text-teal-700 dark:text-teal-300 font-semibold hover:underline cursor-pointer"
                  >
                    Clear day filter ({selectedDayKey})
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center mb-1.5">
              {WEEKDAYS.map((w) => (
                <div key={w} className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 py-1">
                  {w}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {calendarDays.map((cell, idx) => {
                if (!cell.dateKey) {
                  return <div key={`empty-${idx}`} className="h-14 sm:h-16" />;
                }
                const isSelected = selectedDayKey === cell.dateKey;
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    title={
                      cell.isFuture
                        ? cell.futureDue > 0
                          ? `${cell.futureDue} ${cell.futureDue === 1 ? 'dose' : 'doses'} scheduled`
                          : 'Rest day'
                        : cell.scheduled > 0 || cell.completed > 0 || cell.skipped > 0
                          ? [
                              `${cell.completed} of ${Math.max(cell.scheduled, cell.completed)} logged`,
                              cell.skipped > 0 ? `${cell.skipped} skipped` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : undefined
                    }
                    onClick={() =>
                      setSelectedDayKey((prev) => (prev === cell.dateKey ? null : cell.dateKey))
                    }
                    className={`h-14 sm:h-16 rounded-xl border p-1.5 flex flex-col items-start justify-between text-left transition-all cursor-pointer ${getCellStyle(
                      cell
                    )} ${
                      isSelected
                        ? 'ring-2 ring-teal-600 dark:ring-teal-400'
                        : cell.isToday
                        ? 'ring-1 ring-slate-900 dark:ring-slate-100'
                        : ''
                    }`}
                  >
                    <span className="font-mono text-xs">{cell.dayNum}</span>
                    {cell.isFuture ? (
                      cell.futureDue > 0 && (
                        <span className="font-mono text-[10px] leading-none opacity-85">
                          {cell.futureDue} due
                        </span>
                      )
                    ) : cell.completed > 0 || cell.scheduled > 0 ? (
                      <span className="font-mono text-[10px] leading-none opacity-85">
                        {cell.completed}/{Math.max(cell.scheduled, cell.completed)}
                        {cell.skipped > 0 && (
                          <span className="opacity-70 ml-1 inline-flex items-center gap-px align-middle">
                            <SkipForward className="w-2.5 h-2.5" aria-hidden="true" />
                            {cell.skipped}
                          </span>
                        )}
                      </span>
                    ) : (
                      cell.skipped > 0 && (
                        <span className="text-[10px] leading-none opacity-85">Skipped</span>
                      )
                    )}
                  </button>
                );
              })}
            </div>

            {selectedDayKey && selectedDayKey > todayKey && (
              <div
                id="history-future-scheduled"
                className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2"
              >
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Scheduled doses ·{' '}
                  {parseLocalDateKey(selectedDayKey).toLocaleDateString(undefined, {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                  })}
                </h3>
                {selectedDayFutureSlots.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No doses scheduled for this day (rest day).
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {selectedDayFutureSlots.map((slot) => (
                      <li
                        key={`${slot.protocol.id}|${slot.scheduledDateKey}|${slot.slotIndex}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: slot.protocol.color }}
                          />
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {slot.protocol.name}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[11px] ${
                              slot.carriedOver
                                ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-medium'
                                : 'bg-slate-100 dark:bg-slate-800'
                            }`}
                          >
                            {slot.slotLabel}
                            {slot.carriedOver &&
                              ` · from ${formatScheduledDayLabel(slot.scheduledDateKey, todayKey)}`}
                          </span>
                          <span className="text-[11px] text-slate-400">{slot.protocol.route}</span>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 font-mono text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                          {slot.protocol.doseAmount} {slot.protocol.doseUnit} ·{' '}
                          {formatNumber(slot.protocol.syringeUnits, 1)} IU
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {selectedDayKey && selectedDayAdjustedSlots.length > 0 && (
              <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Skipped &amp; deferred ·{' '}
                  {parseLocalDateKey(selectedDayKey).toLocaleDateString(undefined, {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                  })}
                </h3>
                <ul className="space-y-1.5">
                  {selectedDayAdjustedSlots.map((slot) => {
                    const adj = slot.adjustment!;
                    return (
                      <li
                        key={adj.id}
                        className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300"
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: slot.protocol.color }}
                        />
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {slot.protocol.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                          {slot.slotLabel}
                          {slot.carriedOver &&
                            ` · from ${formatScheduledDayLabel(slot.scheduledDateKey, todayKey)}`}
                        </span>
                        {adj.kind === 'skipped' ? (
                          <span className="text-amber-700 dark:text-amber-300 font-medium">
                            Skipped{adj.reason ? ` · ${adj.reason}` : ''}
                          </span>
                        ) : (
                          <span className="text-sky-700 dark:text-sky-300 font-medium">
                            Deferred to{' '}
                            {adj.deferredUntil
                              ? formatRelativeDayTime(new Date(adj.deferredUntil), today)
                              : '—'}
                            {adj.deferredUntil && new Date(adj.deferredUntil) < today && ' · not logged'}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          {/* Filterable Log Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Injection Log ({filteredLogs.length})
                </h2>
                {vialFilter && (
                  <button
                    type="button"
                    onClick={() => setVialFilter(null)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-[11px] font-semibold text-teal-700 dark:text-teal-300 cursor-pointer"
                  >
                    Vial:{' '}
                    {activeVialFilterRecord?.batchNumber ||
                      activeVialFilterRecord?.reconstitutedDate ||
                      vialFilter}
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 sm:flex-initial">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search site, lot, notes..."
                    className="w-full sm:w-48 pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                  />
                </div>

                <select
                  value={protocolFilter}
                  onChange={(e) => setProtocolFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-500"
                >
                  <option value="all">All Protocols</option>
                  {protocols.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.deletedAt ? ' (Deleted)' : ''}
                    </option>
                  ))}
                </select>

                <select
                  value={routeFilter}
                  onChange={(e) => setRouteFilter(e.target.value as 'all' | Route)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-500"
                >
                  <option value="all">All Routes</option>
                  <option value="SubQ">SubQ</option>
                  <option value="IM">IM</option>
                </select>
              </div>
            </div>

            {filteredLogs.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                No injection logs match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <th className="py-2.5 pr-4">Date &amp; Time</th>
                      <th className="py-2.5 pr-4">Compound</th>
                      <th className="py-2.5 pr-4">Dose / Draw</th>
                      <th className="py-2.5 pr-4">Site</th>
                      <th className="py-2.5 pr-4">Notes</th>
                      <th className="py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 pr-4 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {new Date(log.timestamp).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          {log.scheduledDateKey &&
                            log.scheduledDateKey !== toLocalDateKey(new Date(log.timestamp)) && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-[10px] font-sans font-medium text-sky-700 dark:text-sky-300">
                                for {formatScheduledDayLabel(log.scheduledDateKey, todayKey)}
                              </span>
                            )}
                        </td>
                        <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {log.protocolName}
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            {log.route}
                          </span>
                          {log.batchNumber && (
                            <span className="ml-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/40 font-mono text-[10px] font-medium text-sky-700 dark:text-sky-300">
                              {log.batchNumber}
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {log.doseAmount} {log.doseUnit}{' '}
                          <span className="text-teal-700 dark:text-teal-400">
                            ({formatNumber(log.syringeUnits, 1)} IU)
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {ZONE_MAP[log.siteId]?.label ?? log.siteId}
                        </td>
                        <td className="py-3 pr-4 text-slate-500 dark:text-slate-400 max-w-xs truncate">
                          {log.notes || '—'}
                        </td>
                        <td className="py-3 text-right">
                          <button
                            type="button"
                            onClick={() => onDeleteLog(log.id)}
                            title="Delete log entry"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {subTab === 'vials' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={vialSearchQuery}
                  onChange={(e) => setVialSearchQuery(e.target.value)}
                  placeholder="Search compound, lot, vendor..."
                  className="w-full sm:w-52 pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                />
              </div>
              <select
                value={vialProtocolFilter}
                onChange={(e) => setVialProtocolFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-500"
              >
                <option value="all">All Protocols</option>
                {protocols.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.deletedAt ? ' (Deleted)' : ''}
                  </option>
                ))}
              </select>
              <select
                value={vialStatusFilter}
                onChange={(e) => setVialStatusFilter(e.target.value as 'all' | 'active' | VialEndReason)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-500"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="finished">Finished</option>
                <option value="replaced">Replaced</option>
                <option value="expired">Expired</option>
                <option value="discarded">Discarded</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => exportVialHistoryAsCsv(vialHistory, logs, userName)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 self-start md:self-auto cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Export Vials CSV
            </button>
          </div>

          {filteredVials.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {vialHistory.length === 0
                ? 'No vials logged yet. Reconstitute a vial from Protocols or Storage to start tracking history.'
                : 'No vials match the current filters.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredVials.map((vial) => {
                const statusKey: 'active' | VialEndReason = vial.endedAt
                  ? vial.endReason ?? 'finished'
                  : 'active';
                const statusMeta = VIAL_END_LABELS[statusKey];
                const usage = computeVialUsage(vial, logs, todayKey);
                const endDateStr = vial.endedAt ? toLocalDateKey(new Date(vial.endedAt)) : 'Present';

                return (
                  <div
                    key={vial.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                              {vial.protocolName}
                            </h3>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${statusMeta.badge}`}
                            >
                              {statusMeta.label}
                            </span>
                          </div>
                          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            {formatNumber(vial.vialQuantityMg, 3)} mg / {formatNumber(vial.bacWaterMl, 2)} mL BAC ·{' '}
                            {formatNumber(vial.concentrationMgPerMl, 2)} mg/mL
                          </p>
                        </div>
                        <div className="text-right font-mono text-xs text-slate-500 dark:text-slate-400 shrink-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {usage.dosesLogged} {usage.dosesLogged === 1 ? 'dose' : 'doses'}
                          </div>
                          <div>{formatNumber(usage.usedMg, 2)} mg used</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Clock className="w-3 h-3" />
                          {vial.reconstitutedDate} → {endDateStr}
                        </span>
                        <span
                          className={`font-mono ${
                            usage.isExpired
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : ''
                          }`}
                        >
                          ({usage.ageDays}d{usage.isExpired ? ` >${RECONSTITUTION_MAX_DAYS}d` : ''})
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        {vial.batchNumber && (
                          <div>
                            Lot: <span className="font-mono text-slate-700 dark:text-slate-300">{vial.batchNumber}</span>
                          </div>
                        )}
                        {vial.vendor && (
                          <div className="truncate">
                            Vendor: <span className="text-slate-700 dark:text-slate-300">{vial.vendor}</span>
                          </div>
                        )}
                        {vial.diluentName && (
                          <div className="col-span-2 truncate">
                            Diluent: <span className="text-slate-700 dark:text-slate-300">{vial.diluentName}</span>
                          </div>
                        )}
                      </div>

                      {vial.notes && (
                        <p className="text-xs text-slate-400 dark:text-slate-500">{vial.notes}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDayKey(null);
                          setProtocolFilter('all');
                          setRouteFilter('all');
                          setSearchQuery('');
                          setVialFilter(vial.id);
                          setSubTab('doses');
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                      >
                        <Syringe className="w-3.5 h-3.5" />
                        View doses ({usage.dosesLogged})
                      </button>

                      {!vial.endedAt && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onEndVial(vial.id, 'finished')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" /> Finish
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onEndVial(vial.id, usage.isExpired ? 'expired' : 'discarded')
                            }
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 dark:text-slate-400 hover:border-rose-300 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                          >
                            {usage.isExpired ? 'Expired' : 'Discard'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'protocols' && (
        <div className="space-y-5">
          {/* Recently Deleted (Trash) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Recently Deleted ({deletedProtocols.length})
              </h2>
              <span className="text-xs text-slate-400">
                Logs &amp; adjustments stay linked until permanently deleted
              </span>
            </div>

            {deletedProtocols.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-3">
                No deleted protocols. Deleted protocols appear here so you can undo or restore them anytime.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {deletedProtocols.map((p) => {
                  const confirming = confirmPermDeleteId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="py-3.5 first:pt-1 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0 opacity-60"
                            style={{ backgroundColor: p.color }}
                          />
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {p.name}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                            Deleted
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {p.doseAmount} {p.doseUnit} · {formatScheduleLabel(p)} · Deleted{' '}
                          {p.deletedAt ? new Date(p.deletedAt).toLocaleString() : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!confirming ? (
                          <>
                            <button
                              type="button"
                              onClick={() => onRestoreProtocol(p.id, false)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950 text-xs font-semibold cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" /> Restore (Paused)
                            </button>
                            <button
                              type="button"
                              onClick={() => onRestoreProtocol(p.id, true)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                            >
                              Restore Active
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmPermDeleteId(p.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" /> Delete Forever
                            </button>
                          </>
                        ) : (
                          <div className="flex items-center gap-2 text-xs">
                            <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-300 font-medium">
                              <AlertTriangle className="w-3.5 h-3.5" /> Permanent?
                            </span>
                            <button
                              type="button"
                              onClick={() => setConfirmPermDeleteId(null)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onPermanentlyDeleteProtocol(p.id);
                                setConfirmPermDeleteId(null);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                            >
                              Confirm Delete
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Protocol Activity Timeline */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Protocol Activity ({filteredProtocolEvents.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={eventProtocolFilter}
                  onChange={(e) => setEventProtocolFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200"
                >
                  <option value="all">All Protocols</option>
                  {protocols.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.deletedAt ? ' (Deleted)' : ''}
                    </option>
                  ))}
                </select>
                <select
                  value={eventTypeFilter}
                  onChange={(e) =>
                    setEventTypeFilter(e.target.value as 'all' | ProtocolEventType)
                  }
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200"
                >
                  <option value="all">All Events</option>
                  {(Object.keys(EVENT_TYPE_META) as ProtocolEventType[]).map((type) => (
                    <option key={type} value={type}>
                      {EVENT_TYPE_META[type].label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredProtocolEvents.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">
                No protocol events recorded yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredProtocolEvents.map((ev) => {
                  const meta = EVENT_TYPE_META[ev.type];
                  return (
                    <li key={ev.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${meta.badge}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {ev.protocolName}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400">
                          {new Date(ev.timestamp).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">{ev.summary}</p>
                      {ev.changes && ev.changes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {ev.changes.map((c) => (
                            <span
                              key={`${ev.id}-${c.field}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300"
                            >
                              <span className="font-semibold">{c.label}:</span>
                              <span className="line-through opacity-60">{c.from || '—'}</span>
                              <ArrowRight className="w-2.5 h-2.5 opacity-60" />
                              <span className="font-mono font-medium">{c.to || '—'}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
