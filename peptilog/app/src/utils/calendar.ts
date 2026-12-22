import type { DoseAdjustment, DoseLog, Protocol } from '../types';
import { formatNumber } from './calculations';
import {
  doseAdjustmentId,
  formatScheduleLabel,
  getScheduledDoseCount,
  toLocalDateKey,
} from './schedule';
import { ZONE_MAP } from './sites';
import { downloadFile, userFilenameSlug } from './storage';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatIcsLocal(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function formatIcsUtc(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

const ICS_MAX_LINE_OCTETS = 75;
const utf8 = new TextEncoder();

/**
 * Folds a content line to at most 75 octets per physical line (RFC 5545 §3.1).
 * Continuation lines start with a single space, which counts toward their 75 octets.
 * Splits only between code points so multi-byte UTF-8 characters stay intact.
 */
export function foldIcsLine(line: string): string {
  if (utf8.encode(line).length <= ICS_MAX_LINE_OCTETS) return line;
  const parts: string[] = [];
  let current = '';
  let currentOctets = 0;
  let limit = ICS_MAX_LINE_OCTETS;
  for (const ch of line) {
    const chOctets = utf8.encode(ch).length;
    if (currentOctets + chOctets > limit) {
      parts.push(current);
      current = ch;
      currentOctets = chOctets;
      limit = ICS_MAX_LINE_OCTETS - 1;
    } else {
      current += ch;
      currentOctets += chOctets;
    }
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function buildCalendarDocument(calendarName: string, events: string[][]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PepiLog//Peptide Protocol Tracker//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    ...events.flat(),
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

/**
 * Exports upcoming scheduled doses for all active protocols as an RFC 5545 .ics calendar file.
 * Skipped doses are omitted and deferred doses are moved to their deferred time; event UIDs
 * stay tied to the original slot so re-importing updates rather than duplicates events.
 */
export function exportScheduleAsIcs(
  protocols: Protocol[],
  userName?: string,
  daysAhead = 60,
  doseAdjustments: DoseAdjustment[] = []
): number {
  const activeProtocols = protocols.filter((p) => p.active && !p.deletedAt);
  const activeById = new Map(activeProtocols.map((p) => [p.id, p]));
  const adjustmentsById = new Map(doseAdjustments.map((a) => [a.id, a]));
  const now = new Date();
  const todayKey = toLocalDateKey(now);
  const lastDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.max(0, daysAhead - 1));
  const lastDateKey = toLocalDateKey(lastDay);
  const dtStamp = formatIcsUtc(now);
  const events: string[][] = [];

  const pushScheduledEvent = (
    proto: Protocol,
    dateKey: string,
    slot: number,
    count: number,
    start: Date,
    deferred: boolean
  ) => {
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    const summary = `PepiLog: ${proto.name} (${proto.doseAmount} ${proto.doseUnit} · ${formatNumber(proto.syringeUnits, 1)} IU)`;
    const descParts = [
      `Compound: ${proto.name}`,
      ...(count === 2 ? [`Slot: ${slot === 0 ? 'AM' : 'PM'}`] : []),
      `Dose: ${proto.doseAmount} ${proto.doseUnit}`,
      `Draw: ${formatNumber(proto.syringeUnits, 1)} IU (${formatNumber(proto.volumeMl, 3)} mL)`,
      `Route: ${proto.route}`,
      `Schedule: ${formatScheduleLabel(proto)}`,
      ...(deferred ? [`Deferred from: ${dateKey}`] : []),
    ];
    if (proto.notes) descParts.push(`Notes: ${proto.notes}`);

    const uid = `pepilog-sched-${proto.id}-${dateKey}-${slot}@pepilog.local`;

    events.push([
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${formatIcsLocal(start)}`,
      `DTEND:${formatIcsLocal(end)}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(summary)}`,
      'END:VALARM',
      'END:VEVENT',
    ]);
  };

  // Doses scheduled on earlier days that were deferred into the exported window
  const carriedOver = doseAdjustments
    .filter((adj) => adj.kind === 'deferred' && adj.dateKey < todayKey && Boolean(adj.deferredUntil))
    .sort((a, b) => (a.deferredUntil ?? '').localeCompare(b.deferredUntil ?? ''));

  for (const adj of carriedOver) {
    const proto = activeById.get(adj.protocolId);
    if (!proto) continue;
    const count = getScheduledDoseCount(proto, adj.dateKey);
    if (adj.slotIndex < 0 || adj.slotIndex >= count) continue;
    const deferredTo = new Date(adj.deferredUntil!);
    if (Number.isNaN(deferredTo.getTime())) continue;
    const targetKey = toLocalDateKey(deferredTo);
    if (targetKey < todayKey || targetKey > lastDateKey) continue;
    pushScheduledEvent(proto, adj.dateKey, adj.slotIndex, count, deferredTo, true);
  }

  for (let offset = 0; offset < daysAhead; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const dateKey = toLocalDateKey(day);

    for (const proto of activeProtocols) {
      const count = getScheduledDoseCount(proto, dateKey);
      if (count <= 0) continue;

      for (let slot = 0; slot < count; slot++) {
        const adjustment = adjustmentsById.get(doseAdjustmentId(proto.id, dateKey, slot));
        if (adjustment?.kind === 'skipped') continue;

        const hour = count === 2 ? (slot === 0 ? 8 : 20) : 8;
        const deferredTo =
          adjustment?.kind === 'deferred' && adjustment.deferredUntil
            ? new Date(adjustment.deferredUntil)
            : null;
        const hasValidDefer = Boolean(deferredTo && !Number.isNaN(deferredTo.getTime()));
        const start = hasValidDefer
          ? deferredTo!
          : new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, 0, 0);

        pushScheduledEvent(proto, dateKey, slot, count, start, hasValidDefer);
      }
    }
  }

  const calTitle = userName ? `PepiLog Schedule (${userName})` : 'PepiLog Schedule';
  const ics = buildCalendarDocument(calTitle, events);
  const dateStr = toLocalDateKey(now);
  downloadFile(ics, `pepilog${userFilenameSlug(userName)}-schedule-${dateStr}.ics`, 'text/calendar;charset=utf-8');
  return events.length;
}

/**
 * Exports logged dose history as an RFC 5545 .ics calendar file.
 */
export function exportLogsAsIcs(logs: DoseLog[], userName?: string): number {
  const now = new Date();
  const dtStamp = formatIcsUtc(now);
  const sorted = logs
    .filter((log) => !Number.isNaN(new Date(log.timestamp).getTime()))
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const events = sorted.map((log): string[] => {
    const start = new Date(log.timestamp);
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    const siteLabel = ZONE_MAP[log.siteId]?.label ?? log.siteId;
    const summary = `PepiLog: ${log.protocolName} (${log.doseAmount} ${log.doseUnit})`;
    const descParts = [
      `Compound: ${log.protocolName}`,
      `Dose: ${log.doseAmount} ${log.doseUnit}`,
      `Draw: ${formatNumber(log.syringeUnits, 1)} IU (${formatNumber(log.volumeMl, 3)} mL)`,
      `Route: ${log.route}`,
      `Injection Site: ${siteLabel}`,
    ];
    if (log.notes) descParts.push(`Notes: ${log.notes}`);

    return [
      'BEGIN:VEVENT',
      `UID:pepilog-log-${log.id}@pepilog.local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${formatIcsUtc(start)}`,
      `DTEND:${formatIcsUtc(end)}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
      `LOCATION:${escapeIcsText(siteLabel)}`,
      'END:VEVENT',
    ];
  });

  const calTitle = userName ? `PepiLog History (${userName})` : 'PepiLog History';
  const ics = buildCalendarDocument(calTitle, events);
  const dateStr = toLocalDateKey(now);
  downloadFile(ics, `pepilog${userFilenameSlug(userName)}-logs-${dateStr}.ics`, 'text/calendar;charset=utf-8');
  return events.length;
}
