import type { DoseAdjustment, DoseLog, Protocol } from '../types';
import { toMg } from './calculations';

export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseLocalDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function dateKeyToUtcDay(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

/**
 * Whole calendar days from startKey to endKey (YYYY-MM-DD). Counted on UTC dates so a 23- or
 * 25-hour local day at a daylight-saving change can't make the count off by one.
 */
export function daysBetweenDateKeys(startKey: string, endKey: string): number {
  return Math.round((dateKeyToUtcDay(endKey) - dateKeyToUtcDay(startKey)) / MS_PER_DAY);
}

export const RECONSTITUTION_MAX_DAYS = 28;

export function isReconstitutionExpired(
  reconstitutedDate: string,
  todayKey: string = toLocalDateKey(new Date())
): boolean {
  return Math.max(0, daysBetweenDateKeys(reconstitutedDate, todayKey)) > RECONSTITUTION_MAX_DAYS;
}

/**
 * Returns number of doses scheduled for a protocol on a specific YYYY-MM-DD date.
 */
export function getScheduledDoseCount(protocol: Protocol, dateKey: string): number {
  if (!protocol.active || protocol.deletedAt) return 0;
  const daysSinceStart = daysBetweenDateKeys(protocol.startDate, dateKey);
  if (daysSinceStart < 0) return 0;

  switch (protocol.frequencyType) {
    case 'daily':
      return 1;
    case 'twice_daily':
      return 2;
    case 'every_other_day':
      return daysSinceStart % 2 === 0 ? 1 : 0;
    case 'specific_days': {
      const dow = parseLocalDateKey(dateKey).getDay();
      return protocol.specificDays?.includes(dow) ? 1 : 0;
    }
    case 'cycling': {
      const onDays = Math.max(1, protocol.cycleOnDays ?? 5);
      const offDays = Math.max(1, protocol.cycleOffDays ?? 2);
      const cycleLen = onDays + offDays;
      return daysSinceStart % cycleLen < onDays ? 1 : 0;
    }
    default:
      return 0;
  }
}

export function formatScheduleLabel(protocol: Protocol): string {
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  switch (protocol.frequencyType) {
    case 'daily':
      return 'Daily';
    case 'twice_daily':
      return 'Twice Daily (AM/PM)';
    case 'every_other_day':
      return 'Every Other Day';
    case 'specific_days': {
      const days = [...(protocol.specificDays ?? [])].sort((a, b) => a - b);
      if (days.length === 0) return 'No days set';
      return days.map((d) => dayNames[d]).join(', ');
    }
    case 'cycling':
      return `${protocol.cycleOnDays ?? 5}d On / ${protocol.cycleOffDays ?? 2}d Off`;
  }
}

/**
 * Spreads batch entries 1 second apart for deterministic ordering, shifting the start
 * earlier when needed so every entry stays on the same local calendar day as baseTime.
 */
export function computeBatchTimestamps(baseTime: Date, count: number): string[] {
  const spreadMs = Math.max(0, count - 1) * 1000;
  const endOfDay = new Date(
    baseTime.getFullYear(),
    baseTime.getMonth(),
    baseTime.getDate(),
    23,
    59,
    59,
    0
  ).getTime();
  const startMs = Math.min(baseTime.getTime(), endOfDay - spreadMs);
  return Array.from({ length: count }, (_, idx) => new Date(startMs + idx * 1000).toISOString());
}

export function doseAdjustmentId(protocolId: string, dateKey: string, slotIndex: number): string {
  return `${protocolId}|${dateKey}|${slotIndex}`;
}

/**
 * The scheduled date a log counts toward: the date it fulfils when it was a deferred dose
 * taken on a later day, otherwise the local date it was taken.
 */
export function getLogScheduleDateKey(log: DoseLog): string {
  return log.scheduledDateKey ?? toLocalDateKey(new Date(log.timestamp));
}

export type SlotStatus = 'logged' | 'skipped' | 'deferred' | 'pending';

export interface ScheduledSlot {
  protocol: Protocol;
  slotIndex: number;
  slotLabel: string;
  /** The date this slot is scheduled on (YYYY-MM-DD). */
  scheduledDateKey: string;
  logged?: DoseLog;
  adjustment?: DoseAdjustment;
}

export function getSlotStatus(slot: ScheduledSlot): SlotStatus {
  if (slot.logged) return 'logged';
  if (slot.adjustment?.kind === 'skipped') return 'skipped';
  if (slot.adjustment?.kind === 'deferred') return 'deferred';
  return 'pending';
}

function deferredToDateKey(adjustment: DoseAdjustment | undefined): string | null {
  if (!adjustment?.deferredUntil) return null;
  const d = new Date(adjustment.deferredUntil);
  return Number.isNaN(d.getTime()) ? null : toLocalDateKey(d);
}

export function getScheduledSlotsForDate(
  protocols: Protocol[],
  logs: DoseLog[],
  dateKey: string,
  adjustments: DoseAdjustment[] = []
): ScheduledSlot[] {
  const dayLogs = logs.filter((l) => getLogScheduleDateKey(l) === dateKey);
  const dayAdjustments = new Map(
    adjustments.filter((a) => a.dateKey === dateKey).map((a) => [a.id, a])
  );
  const slots: ScheduledSlot[] = [];

  for (const protocol of protocols) {
    const count = getScheduledDoseCount(protocol, dateKey);
    if (count === 0) continue;

    const matchedBySlot = matchLogsToSlots(
      dayLogs.filter((l) => l.protocolId === protocol.id),
      count
    );

    for (let i = 0; i < count; i++) {
      const matched = matchedBySlot[i];
      slots.push({
        protocol,
        slotIndex: i,
        slotLabel:
          count === 2
            ? i === 0
              ? 'AM Dose'
              : 'PM Dose'
            : protocol.frequencyType === 'daily'
              ? 'Daily Dose'
              : 'Scheduled Dose',
        scheduledDateKey: dateKey,
        logged: matched,
        adjustment: dayAdjustments.get(doseAdjustmentId(protocol.id, dateKey, i)),
      });
    }
  }

  return slots;
}

/**
 * Assigns a protocol's logs for one day to its `count` scheduled slots:
 * - a log with a valid slotIndex claims that slot (the earliest one wins);
 * - logs without a usable slotIndex (e.g. logged from a protocol card, or from before slot
 *   tracking) fill the remaining open slots in time order;
 * - unscheduled extra doses never fill a slot, and a log for one slot never fills another.
 */
function matchLogsToSlots(protoLogs: DoseLog[], count: number): Array<DoseLog | undefined> {
  const byTime = protoLogs
    .filter((l) => !l.unscheduled)
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  const slots: Array<DoseLog | undefined> = new Array(count).fill(undefined);
  const hasSlot = (l: DoseLog) =>
    typeof l.slotIndex === 'number' && Number.isInteger(l.slotIndex) && l.slotIndex >= 0 && l.slotIndex < count;

  for (const log of byTime) {
    if (hasSlot(log) && !slots[log.slotIndex!]) slots[log.slotIndex!] = log;
  }
  const loose = byTime.filter((l) => !hasSlot(l));
  for (let i = 0; i < count && loose.length > 0; i++) {
    if (!slots[i]) slots[i] = loose.shift();
  }
  return slots;
}

export interface ChecklistItem extends ScheduledSlot {
  status: SlotStatus;
  /** Scheduled on an earlier day and deferred to this one. */
  carriedOver: boolean;
  /** Scheduled on this day but deferred to a later day, so no longer due on it. */
  deferredAway: boolean;
  /** True when the protocol has since been deleted, keeping today's completed dose visible. */
  protocolDeleted?: boolean;
  /**
   * A dose taken on this day that doesn't fill one of its scheduled slots: an extra dose, a
   * second dose of a once-daily protocol, or a dose on a rest day or for a paused protocol.
   * Always `logged`; not part of the day's schedule, so not counted as due or completed.
   */
  additionalDose?: boolean;
}

function buildDeletedProtocolStub(log: DoseLog): Protocol {
  const logDateKey = getLogScheduleDateKey(log);
  return {
    id: log.protocolId,
    name: log.protocolName,
    doseAmount: log.doseAmount,
    doseUnit: log.doseUnit,
    syringeUnits: log.syringeUnits,
    volumeMl: log.volumeMl,
    syringeSize: 0.5,
    route: log.route,
    frequencyType: 'daily',
    startDate: logDateKey,
    vialQuantityMg: 0,
    remainingMg: 0,
    bacWaterMl: 0,
    reconstitutedDate: logDateKey,
    active: false,
    color: '#64748b',
  };
}

/**
 * The checklist for one day: that day's scheduled slots plus doses deferred to it from
 * earlier days (shown first). Doses deferred to a later day stay listed but are flagged
 * `deferredAway`. Completed doses whose protocol was later deleted remain listed as logged.
 */
export function getDailyChecklist(
  protocols: Protocol[],
  logs: DoseLog[],
  adjustments: DoseAdjustment[],
  dateKey: string
): ChecklistItem[] {
  const own: ChecklistItem[] = getScheduledSlotsForDate(protocols, logs, dateKey, adjustments).map(
    (slot) => {
      const status = getSlotStatus(slot);
      const toKey = deferredToDateKey(slot.adjustment);
      return {
        ...slot,
        status,
        carriedOver: false,
        deferredAway: status === 'deferred' && toKey !== null && toKey > dateKey,
      };
    }
  );

  const carried: ChecklistItem[] = [];
  for (const adj of adjustments) {
    // Skipping a deferred dose keeps deferredUntil, so it stays visible on the day it moved to
    if (adj.dateKey >= dateKey || deferredToDateKey(adj) !== dateKey) continue;
    const protocol = protocols.find((p) => p.id === adj.protocolId);
    if (!protocol) continue;
    const slot = getScheduledSlotsForDate([protocol], logs, adj.dateKey, adjustments).find(
      (s) => s.slotIndex === adj.slotIndex
    );
    if (!slot) continue;
    carried.push({ ...slot, status: getSlotStatus(slot), carriedOver: true, deferredAway: false });
  }

  // Keep already-logged doses from deleted protocols on today's checklist (un-dosed slots are removed)
  const existingProtocolIds = new Set(protocols.filter((p) => !p.deletedAt).map((p) => p.id));
  const deletedLogsForDay = logs
    .filter((log) => {
      if (log.unscheduled || existingProtocolIds.has(log.protocolId)) return false;
      const ts = new Date(log.timestamp);
      if (Number.isNaN(ts.getTime())) return false;
      const schedKey = getLogScheduleDateKey(log);
      if (schedKey === dateKey) return true;
      return Boolean(log.scheduledDateKey) && schedKey < dateKey && toLocalDateKey(ts) === dateKey;
    })
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const hasSlot1ByGroup = new Map<string, boolean>();
  for (const log of deletedLogsForDay) {
    if (log.slotIndex === 1) {
      hasSlot1ByGroup.set(`${log.protocolId}|${getLogScheduleDateKey(log)}`, true);
    }
  }

  const usedSlotsByGroup = new Map<string, Set<number>>();
  for (const log of deletedLogsForDay) {
    const schedKey = getLogScheduleDateKey(log);
    const groupKey = `${log.protocolId}|${schedKey}`;
    let used = usedSlotsByGroup.get(groupKey);
    if (!used) {
      used = new Set<number>();
      usedSlotsByGroup.set(groupKey, used);
    }
    let slotIndex: number;
    if (
      typeof log.slotIndex === 'number' &&
      Number.isInteger(log.slotIndex) &&
      log.slotIndex >= 0 &&
      !used.has(log.slotIndex)
    ) {
      slotIndex = log.slotIndex;
    } else {
      slotIndex = 0;
      while (used.has(slotIndex)) slotIndex += 1;
    }
    used.add(slotIndex);

    const isTwiceDaily = hasSlot1ByGroup.get(groupKey) === true;
    const slotLabel = isTwiceDaily
      ? slotIndex === 0
        ? 'AM Dose'
        : slotIndex === 1
          ? 'PM Dose'
          : 'Logged Dose'
      : 'Logged Dose';
    const carriedOver = schedKey < dateKey;
    const item: ChecklistItem = {
      protocol: buildDeletedProtocolStub(log),
      slotIndex,
      slotLabel,
      scheduledDateKey: schedKey,
      logged: log,
      status: 'logged',
      carriedOver,
      deferredAway: false,
      protocolDeleted: true,
    };
    if (carriedOver) {
      carried.push(item);
    } else {
      own.push(item);
    }
  }

  carried.sort((a, b) => a.scheduledDateKey.localeCompare(b.scheduledDateKey));

  // Doses taken on this day that no row above shows: extra doses and any other dose that
  // doesn't fill a scheduled slot. They are listed as logged, after the day's schedule.
  const shownLogIds = new Set(
    [...carried, ...own].map((item) => item.logged?.id).filter((id): id is string => Boolean(id))
  );
  const protocolById = new Map(protocols.map((p) => [p.id, p]));
  const additional = logs
    .filter((log) => {
      if (shownLogIds.has(log.id)) return false;
      const taken = new Date(log.timestamp);
      return !Number.isNaN(taken.getTime()) && toLocalDateKey(taken) === dateKey;
    })
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  additional.forEach((log, idx) => {
    const protocol = protocolById.get(log.protocolId);
    const deleted = !protocol || Boolean(protocol.deletedAt);
    const scheduledDateKey = log.unscheduled ? dateKey : getLogScheduleDateKey(log);
    own.push({
      protocol: deleted ? buildDeletedProtocolStub(log) : protocol,
      // Negative so it never collides with a real slot index in keys
      slotIndex: -1 - idx,
      slotLabel: log.unscheduled ? 'Extra dose' : 'Logged dose',
      scheduledDateKey,
      logged: log,
      status: 'logged',
      carriedOver: scheduledDateKey < dateKey,
      deferredAway: false,
      additionalDose: true,
      ...(deleted ? { protocolDeleted: true } : {}),
    });
  });

  return [...carried, ...own];
}

/** Whether a checklist item still needs to be logged on its checklist day. */
export function isChecklistItemDue(item: ChecklistItem): boolean {
  return (item.status === 'pending' || item.status === 'deferred') && !item.deferredAway;
}

export function getVialStatus(protocol: Protocol, todayKey: string = toLocalDateKey(new Date())) {
  const doseMg = toMg(protocol.doseAmount, protocol.doseUnit);
  const remainingDoses = doseMg > 0 ? Math.floor(protocol.remainingMg / doseMg + 1e-9) : 0;
  const totalDoses = doseMg > 0 ? Math.floor(protocol.vialQuantityMg / doseMg + 1e-9) : 0;
  const remainingPercent =
    protocol.vialQuantityMg > 0
      ? Math.max(0, Math.min(100, (protocol.remainingMg / protocol.vialQuantityMg) * 100))
      : 0;
  const vialAgeDays = Math.max(0, daysBetweenDateKeys(protocol.reconstitutedDate, todayKey));
  const isExpired = vialAgeDays > RECONSTITUTION_MAX_DAYS;
  const isLow = remainingDoses <= 3 || remainingPercent <= 20;

  return {
    remainingDoses,
    totalDoses,
    remainingPercent,
    vialAgeDays,
    isExpired,
    isLow,
  };
}

/**
 * Adherence ignores intentionally skipped doses (like rest days) and deferred doses that
 * are still waiting to be taken; a deferred dose that was never logged counts as missed.
 */
export function computeAdherenceStreak(
  protocols: Protocol[],
  logs: DoseLog[],
  today: Date = new Date(),
  adjustments: DoseAdjustment[] = []
): { streakDays: number; adherence30d: number } {
  const activeProtocols = protocols.filter((p) => p.active && !p.deletedAt);
  if (activeProtocols.length === 0) {
    return { streakDays: 0, adherence30d: 0 };
  }

  const todayKey = toLocalDateKey(today);
  const countedSlots = (key: string) =>
    getScheduledSlotsForDate(activeProtocols, logs, key, adjustments).filter((slot) => {
      const status = getSlotStatus(slot);
      if (status === 'skipped') return false;
      if (status === 'deferred') {
        const toKey = deferredToDateKey(slot.adjustment);
        if (toKey !== null && toKey >= todayKey) return false; // still waiting
      }
      return true;
    });

  // Calculate streak backwards from yesterday (or today if today is already 100% done)
  let streakDays = 0;
  const todaySlots = countedSlots(todayKey);
  const todayComplete =
    todaySlots.length > 0 && todaySlots.every((s) => Boolean(s.logged));

  const startOffset = todayComplete ? 0 : 1;
  for (let offset = startOffset; offset < 60; offset++) {
    const d = new Date(today);
    d.setDate(d.getDate() - offset);
    const slots = countedSlots(toLocalDateKey(d));
    if (slots.length === 0) {
      // Rest days and fully skipped days don't break the streak
      continue;
    }
    const allDone = slots.every((s) => Boolean(s.logged));
    if (allDone) {
      streakDays++;
    } else {
      break;
    }
  }

  // 30-day adherence rate (excluding today's still-pending doses)
  let totalScheduled = 0;
  let totalCompleted = 0;
  for (let offset = 1; offset <= 30; offset++) {
    const d = new Date(today);
    d.setDate(d.getDate() - offset);
    const slots = countedSlots(toLocalDateKey(d));
    totalScheduled += slots.length;
    totalCompleted += slots.filter((s) => Boolean(s.logged)).length;
  }

  // Include today's completed doses in numerator & denominator
  totalScheduled += todaySlots.filter((s) => Boolean(s.logged)).length;
  totalCompleted += todaySlots.filter((s) => Boolean(s.logged)).length;

  const adherence30d =
    totalScheduled > 0 ? Math.round((totalCompleted / totalScheduled) * 100) : 100;

  return { streakDays, adherence30d };
}

/**
 * Formats a time relative to `now`'s day: "Today 3:45 PM", "Tomorrow 8:00 AM", or "Sat, Dec 20 8:00 AM".
 */
export function formatRelativeDayTime(date: Date, now: Date = new Date()): string {
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dayDiff = daysBetweenDateKeys(toLocalDateKey(now), toLocalDateKey(date));
  if (dayDiff === 0) return `Today ${time}`;
  if (dayDiff === 1) return `Tomorrow ${time}`;
  if (dayDiff === -1) return `Yesterday ${time}`;
  const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day} ${time}`;
}

/** Short label for a scheduled date relative to today, e.g. "Tomorrow", "Yesterday", or "Mon, Dec 15". */
export function formatScheduledDayLabel(dateKey: string, todayKey: string): string {
  const diff = daysBetweenDateKeys(dateKey, todayKey);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff === -1) return 'Tomorrow';
  return parseLocalDateKey(dateKey).toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export interface UpcomingScheduleDay {
  dateKey: string;
  items: ChecklistItem[];
}

/**
 * Returns upcoming days (starting tomorrow, up to `daysAhead` days) that have scheduled
 * or carried-over deferred doses due. Respects active/non-deleted protocols, cycling,
 * specific days, start dates, skips, and deferrals.
 */
export function getUpcomingSchedule(
  protocols: Protocol[],
  logs: DoseLog[],
  adjustments: DoseAdjustment[],
  todayKey: string,
  daysAhead = 7
): UpcomingScheduleDay[] {
  const activeProtocols = protocols.filter((p) => p.active && !p.deletedAt);
  if (activeProtocols.length === 0 || daysAhead <= 0) return [];

  const base = parseLocalDateKey(todayKey);
  const days: UpcomingScheduleDay[] = [];

  for (let offset = 1; offset <= daysAhead; offset++) {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    const dateKey = toLocalDateKey(dt);
    const items = getDailyChecklist(activeProtocols, logs, adjustments, dateKey).filter(
      (item) => !item.protocolDeleted && isChecklistItemDue(item)
    );
    if (items.length > 0) {
      days.push({ dateKey, items });
    }
  }

  return days;
}
