import type {
  DoseLog,
  InventoryItem,
  Protocol,
  ProtocolEvent,
  ProtocolEventType,
  ProtocolFieldChange,
  VialRecord,
} from '../types';
import { formatNumber, toMg } from './calculations';
import {
  daysBetweenDateKeys,
  formatScheduleLabel,
  RECONSTITUTION_MAX_DAYS,
  toLocalDateKey,
} from './schedule';

/**
 * Normalizes a peptide/compound name for fuzzy matching between Protocols and Inventory.
 * Strips trailing strength tokens like "5mg" or "10 mg" so "BPC-157 5mg" matches "BPC-157".
 */
export function normalizeCompoundName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ml|iu)\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isActiveInventoryItem(item: InventoryItem): boolean {
  return !item.status || item.status === 'active';
}

export function isProtocolDeleted(protocol: Protocol): boolean {
  return Boolean(protocol.deletedAt);
}

/**
 * Whether two names refer to the same compound once strengths and punctuation are ignored
 * ("BPC-157 5mg" and "BPC 157" match). Exact on purpose: a blend ("BPC-157/TB-500") or a
 * name that merely starts the same ("GH" vs "GHK-Cu") is a different compound, and a match
 * here pre-selects stock that reconstituting takes a vial from.
 */
export function namesMatchCompound(a: string, b: string): boolean {
  const na = normalizeCompoundName(a);
  const nb = normalizeCompoundName(b);
  if (!na || !nb) return false;
  return na === nb;
}

/**
 * Returns lyophilized (non-diluent, positive-quantity) stock items sorted with matching
 * compound names first, then FEFO (earliest expiration date first).
 */
export function getAvailableLyophilizedVials(
  inventory: InventoryItem[],
  protocolName?: string
): InventoryItem[] {
  const available = inventory.filter(
    (item) =>
      item.form === 'lyophilized' &&
      item.strengthUnit !== 'mL' &&
      item.quantity > 0 &&
      isActiveInventoryItem(item)
  );

  return available.sort((a, b) => {
    if (protocolName) {
      const aMatch = namesMatchCompound(a.name, protocolName) ? 0 : 1;
      const bMatch = namesMatchCompound(b.name, protocolName) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    const aExp = a.expirationDate || '9999-12-31';
    const bExp = b.expirationDate || '9999-12-31';
    if (aExp !== bExp) return aExp.localeCompare(bExp);
    return a.name.localeCompare(b.name);
  });
}

export function getMatchingProtocols(protocols: Protocol[], itemName: string): Protocol[] {
  return protocols
    .filter((p) => !p.deletedAt)
    .sort((a, b) => {
      const aMatch = namesMatchCompound(a.name, itemName) ? 0 : 1;
      const bMatch = namesMatchCompound(b.name, itemName) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export interface BackupVialSummary {
  count: number;
  nonExpiredCount: number;
  earliestExpiration: string | null;
  matchingItems: InventoryItem[];
}

export function getBackupVialSummary(
  inventory: InventoryItem[],
  protocolName: string,
  todayKey: string = toLocalDateKey(new Date())
): BackupVialSummary {
  const matchingItems = inventory
    .filter(
      (item) =>
        item.form === 'lyophilized' &&
        item.strengthUnit !== 'mL' &&
        item.quantity > 0 &&
        isActiveInventoryItem(item) &&
        namesMatchCompound(item.name, protocolName)
    )
    .sort((a, b) => (a.expirationDate || '9999-12-31').localeCompare(b.expirationDate || '9999-12-31'));

  let count = 0;
  let nonExpiredCount = 0;
  let earliestExpiration: string | null = null;

  for (const item of matchingItems) {
    count += item.quantity;
    const isExpired = Boolean(item.expirationDate && item.expirationDate < todayKey);
    if (!isExpired) {
      nonExpiredCount += item.quantity;
      if (item.expirationDate && (!earliestExpiration || item.expirationDate < earliestExpiration)) {
        earliestExpiration = item.expirationDate;
      }
    }
  }

  return { count, nonExpiredCount, earliestExpiration, matchingItems };
}

/**
 * The vial a dose taken on `doseDateKey` (local YYYY-MM-DD) was drawn from: the protocol's
 * active vial when the dose is on/after that vial's reconstitution date, otherwise the
 * protocol's earlier vial whose reconstitution-to-end window covers the date (latest first).
 * Returns null when no vial is known for that date (e.g. data from before vial tracking).
 */
export function findVialForDose(
  protocol: Protocol,
  vialHistory: VialRecord[],
  doseDateKey: string
): { vialId: string; batchNumber?: string } | null {
  if (protocol.activeVialId && doseDateKey >= protocol.reconstitutedDate) {
    return {
      vialId: protocol.activeVialId,
      ...(protocol.activeBatchNumber ? { batchNumber: protocol.activeBatchNumber } : {}),
    };
  }
  const earlier = vialHistory
    .filter((v) => {
      if (v.protocolId !== protocol.id || v.id === protocol.activeVialId) return false;
      if (v.reconstitutedDate > doseDateKey) return false;
      return !v.endedAt || toLocalDateKey(new Date(v.endedAt)) >= doseDateKey;
    })
    .sort((a, b) => b.reconstitutedDate.localeCompare(a.reconstitutedDate));
  const vial = earlier[0];
  if (!vial) return null;
  return { vialId: vial.id, ...(vial.batchNumber ? { batchNumber: vial.batchNumber } : {}) };
}

export function computeVialUsage(
  vial: VialRecord,
  logs: DoseLog[],
  todayKey: string = toLocalDateKey(new Date())
): {
  dosesLogged: number;
  usedMg: number;
  remainingMg: number;
  ageDays: number;
  isExpired: boolean;
} {
  const matched = logs.filter((l) => l.vialId === vial.id);
  const usedMg = Number(
    matched.reduce((sum, l) => sum + toMg(l.doseAmount, l.doseUnit), 0).toFixed(6)
  );
  const remainingMg = Math.max(0, Number((vial.vialQuantityMg - usedMg).toFixed(6)));
  const endDateKey = vial.endedAt ? toLocalDateKey(new Date(vial.endedAt)) : todayKey;
  const ageDays = Math.max(0, daysBetweenDateKeys(vial.reconstitutedDate, endDateKey));
  const isExpired = ageDays > RECONSTITUTION_MAX_DAYS;
  return {
    dosesLogged: matched.length,
    usedMg,
    remainingMg,
    ageDays,
    isExpired,
  };
}

export function computeProtocolChanges(prev: Protocol, next: Protocol): ProtocolFieldChange[] {
  const changes: ProtocolFieldChange[] = [];
  const push = (field: string, label: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, label, from, to });
  };

  push('name', 'Name', prev.name, next.name);
  push(
    'dose',
    'Dose',
    `${formatNumber(prev.doseAmount, 4)} ${prev.doseUnit}`,
    `${formatNumber(next.doseAmount, 4)} ${next.doseUnit}`
  );
  push(
    'vialQuantityMg',
    'Vial Size',
    `${formatNumber(prev.vialQuantityMg, 3)} mg`,
    `${formatNumber(next.vialQuantityMg, 3)} mg`
  );
  push(
    'bacWaterMl',
    'BAC Water',
    `${formatNumber(prev.bacWaterMl, 2)} mL`,
    `${formatNumber(next.bacWaterMl, 2)} mL`
  );
  push(
    'syringeUnits',
    'Draw',
    `${formatNumber(prev.syringeUnits, 1)} IU`,
    `${formatNumber(next.syringeUnits, 1)} IU`
  );
  push('syringeSize', 'Syringe', `${prev.syringeSize} mL`, `${next.syringeSize} mL`);
  push('route', 'Route', prev.route, next.route);
  push('schedule', 'Schedule', formatScheduleLabel(prev), formatScheduleLabel(next));
  push('startDate', 'Start Date', prev.startDate, next.startDate);
  push('reconstitutedDate', 'Reconstituted Date', prev.reconstitutedDate, next.reconstitutedDate);
  push('notes', 'Notes', prev.notes ?? '', next.notes ?? '');

  return changes;
}

export function createProtocolEvent(params: {
  protocol: Protocol;
  type: ProtocolEventType;
  summary: string;
  changes?: ProtocolFieldChange[];
  snapshot?: Protocol;
  timestamp?: string;
}): ProtocolEvent {
  const timestamp = params.timestamp ?? new Date().toISOString();
  return {
    id: `pevt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    protocolId: params.protocol.id,
    protocolName: params.protocol.name,
    type: params.type,
    timestamp,
    summary: params.summary,
    ...(params.changes && params.changes.length > 0 ? { changes: params.changes } : {}),
    ...(params.snapshot ? { snapshot: params.snapshot } : {}),
  };
}
