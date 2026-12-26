import type {
  AppState,
  DoseAdjustment,
  DoseLog,
  InjectionZoneId,
  Protocol,
  ProtocolEvent,
  ProtocolEventType,
  UserProfile,
  VialRecord,
} from '../types';
import { computeVialUsage } from './reconstitution';
import { doseAdjustmentId, toLocalDateKey } from './schedule';
import { createSeedData } from './seedData';
import { normalizeZoneId, ZONE_MAP } from './sites';

const STORAGE_KEY = 'peptilog_state_v1';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PROTOCOL_EVENT_TYPES = new Set<ProtocolEventType>([
  'created',
  'updated',
  'paused',
  'resumed',
  'vial_reconstituted',
  'deleted',
  'restored',
]);

function normalizeVialHistory(raw: unknown): VialRecord[] {
  if (!Array.isArray(raw)) return [];
  const valid: VialRecord[] = [];
  for (const item of raw as Array<Partial<VialRecord> | null>) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id !== 'string' || !item.id) continue;
    if (typeof item.protocolName !== 'string' || !item.protocolName.trim()) continue;
    if (typeof item.vialQuantityMg !== 'number' || !(item.vialQuantityMg > 0)) continue;
    if (typeof item.bacWaterMl !== 'number' || !(item.bacWaterMl > 0)) continue;
    if (typeof item.reconstitutedDate !== 'string' || !DATE_KEY_RE.test(item.reconstitutedDate)) {
      continue;
    }
    const hasValidEndedAt =
      typeof item.endedAt === 'string' && !Number.isNaN(Date.parse(item.endedAt));
    const normalizedItem: VialRecord = {
      ...(item as VialRecord),
      protocolName: item.protocolName.trim(),
      concentrationMgPerMl:
        typeof item.concentrationMgPerMl === 'number' && item.concentrationMgPerMl > 0
          ? item.concentrationMgPerMl
          : item.vialQuantityMg / item.bacWaterMl,
      reconstitutedAt:
        typeof item.reconstitutedAt === 'string' && !Number.isNaN(Date.parse(item.reconstitutedAt))
          ? item.reconstitutedAt
          : new Date(0).toISOString(),
    };
    if (hasValidEndedAt) {
      normalizedItem.endedAt = item.endedAt;
    } else {
      delete normalizedItem.endedAt;
      delete normalizedItem.endReason;
    }
    valid.push(normalizedItem);
  }
  return valid;
}

function normalizeProtocolHistory(raw: unknown): ProtocolEvent[] {
  if (!Array.isArray(raw)) return [];
  const valid: ProtocolEvent[] = [];
  for (const item of raw as Array<Partial<ProtocolEvent> | null>) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id !== 'string' || !item.id) continue;
    if (typeof item.protocolId !== 'string' || !item.protocolId) continue;
    if (typeof item.protocolName !== 'string' || !item.protocolName.trim()) continue;
    if (typeof item.type !== 'string' || !VALID_PROTOCOL_EVENT_TYPES.has(item.type as ProtocolEventType)) {
      continue;
    }
    if (typeof item.summary !== 'string') continue;
    valid.push({
      ...(item as ProtocolEvent),
      protocolName: item.protocolName.trim(),
      timestamp:
        typeof item.timestamp === 'string' && !Number.isNaN(Date.parse(item.timestamp))
          ? item.timestamp
          : new Date(0).toISOString(),
    });
  }
  return valid;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLogs(raw: unknown): DoseLog[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map((l) => ({
    ...(l as unknown as DoseLog),
    siteId: typeof l.siteId === 'string' ? normalizeZoneId(l.siteId) : 'abd-lu',
  }));
}

function normalizeDisabledSites(raw: unknown): InjectionZoneId[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw.filter((s): s is string => typeof s === 'string' && s.length > 0).map((s) => normalizeZoneId(s))
    )
  );
}

function normalizeDoseAdjustments(raw: unknown): DoseAdjustment[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, DoseAdjustment>();
  for (const item of raw as Array<Partial<DoseAdjustment> | null>) {
    if (!item || typeof item !== 'object') continue;
    const { protocolId, dateKey, slotIndex, kind } = item;
    if (typeof protocolId !== 'string' || !protocolId) continue;
    if (typeof dateKey !== 'string' || !DATE_KEY_RE.test(dateKey)) continue;
    if (typeof slotIndex !== 'number' || !Number.isInteger(slotIndex) || slotIndex < 0) continue;
    if (kind !== 'skipped' && kind !== 'deferred') continue;
    if (
      kind === 'deferred' &&
      (typeof item.deferredUntil !== 'string' || Number.isNaN(Date.parse(item.deferredUntil)))
    ) {
      continue;
    }
    const id = doseAdjustmentId(protocolId, dateKey, slotIndex);
    byId.set(id, {
      id,
      protocolId,
      dateKey,
      slotIndex,
      kind,
      // A skipped dose keeps the time it had been deferred to: it stays listed on that day, and
      // undoing the skip restores the deferral
      ...(typeof item.deferredUntil === 'string' && !Number.isNaN(Date.parse(item.deferredUntil))
        ? { deferredUntil: item.deferredUntil }
        : {}),
      ...(typeof item.reason === 'string' && item.reason.trim() ? { reason: item.reason.trim() } : {}),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString(),
    });
  }
  return Array.from(byId.values());
}

function normalizeUser(raw: Partial<UserProfile>, fallbackIndex = 0): UserProfile {
  const safeRaw: Partial<UserProfile> = isRecord(raw) ? raw : {};
  return {
    id:
      typeof safeRaw.id === 'string' && safeRaw.id
        ? safeRaw.id
        : `user-${Date.now()}-${fallbackIndex}`,
    name:
      typeof safeRaw.name === 'string' && safeRaw.name.trim()
        ? safeRaw.name.trim()
        : `User ${fallbackIndex + 1}`,
    avatarColor:
      typeof safeRaw.avatarColor === 'string' && safeRaw.avatarColor
        ? safeRaw.avatarColor
        : '#0d9488',
    protocols: Array.isArray(safeRaw.protocols)
      ? (safeRaw.protocols.filter(isRecord) as unknown as Protocol[])
      : [],
    logs: normalizeLogs(safeRaw.logs),
    disabledSites: normalizeDisabledSites(safeRaw.disabledSites),
    inventory: Array.isArray(safeRaw.inventory)
      ? (safeRaw.inventory.filter(isRecord) as unknown as UserProfile['inventory'])
      : [],
    doseAdjustments: normalizeDoseAdjustments(safeRaw.doseAdjustments),
    vialHistory: normalizeVialHistory(safeRaw.vialHistory),
    protocolHistory: normalizeProtocolHistory(safeRaw.protocolHistory),
    isSampleData: Boolean(safeRaw.isSampleData),
  };
}

/** Brings profiles from any source (server, sync record, older version) to the current shape. */
export function normalizeUsers(users: Array<Partial<UserProfile>>): UserProfile[] {
  return users.map((u, i) => normalizeUser(u, i));
}

/** Profiles from a sync record's JSON, or [] when there are none or it is unreadable. */
export function parseUsersJson(json: string): UserProfile[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? normalizeUsers(parsed as Array<Partial<UserProfile>>) : [];
  } catch {
    return [];
  }
}

export function loadAppState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = createSeedData();
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        seed.theme = 'dark';
      }
      saveAppState(seed);
      return seed;
    }

    const parsed = JSON.parse(raw) as Partial<AppState> & {
      protocols?: Protocol[];
      logs?: DoseLog[];
      disabledSites?: InjectionZoneId[];
      isSampleData?: boolean;
    };

    const theme: 'light' | 'dark' = parsed.theme === 'dark' ? 'dark' : 'light';

    // Multi-user v2 state
    if (Array.isArray(parsed.users) && parsed.users.length > 0) {
      const users = normalizeUsers(parsed.users);
      const activeUserId = users.some((u) => u.id === parsed.activeUserId)
        ? (parsed.activeUserId as string)
        : users[0].id;
      return { users, activeUserId, theme };
    }

    // Migrate legacy v1 single-user state seamlessly
    const migratedUser = normalizeUser(
      {
        id: 'user-default',
        name: 'Primary User',
        avatarColor: '#0d9488',
        protocols: parsed.protocols ?? [],
        logs: parsed.logs ?? [],
        disabledSites: parsed.disabledSites ?? [],
        isSampleData: Boolean(parsed.isSampleData),
      },
      0
    );

    const migrated: AppState = {
      users: [migratedUser],
      activeUserId: migratedUser.id,
      theme,
    };
    saveAppState(migrated);
    return migrated;
  } catch {
    return createSeedData();
  }
}

export function saveAppState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Failed to persist state to localStorage:', err);
  }
}

export type StorageMode = 'local' | 'ha-server' | 'ha-local';

const SYNC_BASE_KEY = 'peptilog_sync_base_v1';

/**
 * What this device last agreed with the Home Assistant add-on on: the server revision and
 * the user profiles at that revision. Kept across reloads so that changes which never reached
 * the server (a failed save, or edits made while the app was still loading) are merged on the
 * next launch instead of being replaced by the server's copy.
 */
export interface SyncBase {
  revision: number;
  usersJson: string;
  /** The add-on data store this was synced with (absent for data saved before 2.5.1). */
  storeId?: string;
  /** Server time of that revision, compared with the server's automatic-recovery time. */
  serverUpdatedAt?: string;
}

/** Store identity and timing the server reports with a revision. */
export interface RemoteStateMeta {
  storeId?: string;
  updatedAt?: string;
  /** When the server last restored its own backup copy after damage. */
  recoveredAt?: string;
  /** The revision that backup copy held: writes after it were lost. */
  recoveredRevision?: number;
}

function readRemoteMeta(raw: unknown): RemoteStateMeta {
  if (!isRecord(raw)) return {};
  const meta: RemoteStateMeta = {};
  if (typeof raw.storeId === 'string' && raw.storeId) meta.storeId = raw.storeId;
  if (typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt))) {
    meta.updatedAt = raw.updatedAt;
  }
  if (typeof raw.recoveredAt === 'string' && !Number.isNaN(Date.parse(raw.recoveredAt))) {
    meta.recoveredAt = raw.recoveredAt;
  }
  if (typeof raw.recoveredRevision === 'number') meta.recoveredRevision = raw.recoveredRevision;
  return meta;
}

export function loadSyncBase(): SyncBase | null {
  try {
    const raw = localStorage.getItem(SYNC_BASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncBase> | null;
    if (!parsed || typeof parsed.revision !== 'number' || typeof parsed.usersJson !== 'string') {
      return null;
    }
    return {
      revision: parsed.revision,
      usersJson: parsed.usersJson,
      ...(typeof parsed.storeId === 'string' && parsed.storeId ? { storeId: parsed.storeId } : {}),
      ...(typeof parsed.serverUpdatedAt === 'string' ? { serverUpdatedAt: parsed.serverUpdatedAt } : {}),
    };
  } catch {
    return null;
  }
}

export function saveSyncBase(base: SyncBase): void {
  try {
    localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(base));
  } catch {
    // Out of space: drop the base rather than keep a stale one. The next launch then
    // simply takes the server's copy, as before this feature.
    try {
      localStorage.removeItem(SYNC_BASE_KEY);
    } catch {
      /* ignore */
    }
  }
}

let addonDownloadSupported = false;

export async function checkAddonHealth(): Promise<{
  available: boolean;
  persistOnServer: boolean;
}> {
  try {
    const res = await fetch('./api/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return { available: false, persistOnServer: false };
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      return { available: false, persistOnServer: false };
    }
    const data = (await res.json()) as { ok?: boolean; persistOnServer?: boolean } | null;
    if (!data || data.ok !== true) {
      return { available: false, persistOnServer: false };
    }
    addonDownloadSupported = true;
    return { available: true, persistOnServer: Boolean(data.persistOnServer) };
  } catch {
    return { available: false, persistOnServer: false };
  }
}

export type FetchRemoteUsersResult =
  | { status: 'ok'; users: UserProfile[]; revision: number; meta: RemoteStateMeta }
  | { status: 'empty'; revision: 0 }
  | { status: 'unavailable' };

export async function fetchRemoteUsers(): Promise<FetchRemoteUsersResult> {
  try {
    const res = await fetch('./api/state', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      return { status: 'unavailable' };
    }
    if (res.status === 404) {
      const body = (await res.json().catch(() => null)) as { revision?: number } | null;
      if (body && body.revision === 0) {
        return { status: 'empty', revision: 0 };
      }
      return { status: 'unavailable' };
    }
    if (!res.ok) return { status: 'unavailable' };
    const parsed = (await res.json()) as {
      users?: Partial<UserProfile>[];
      revision?: number;
    } | null;
    if (!parsed || !Array.isArray(parsed.users) || parsed.users.length === 0) {
      return { status: 'unavailable' };
    }
    const users = normalizeUsers(parsed.users);
    const revision =
      typeof parsed.revision === 'number' && parsed.revision > 0 ? parsed.revision : 1;
    return { status: 'ok', users, revision, meta: readRemoteMeta(parsed) };
  } catch {
    return { status: 'unavailable' };
  }
}

export type SaveRemoteUsersResult =
  | { status: 'ok'; revision: number; meta: RemoteStateMeta }
  | { status: 'conflict'; users: UserProfile[]; revision: number; meta: RemoteStateMeta }
  | { status: 'error' };

/**
 * Saves to the add-on, based on the copy this device last saw. `baseUpdatedAt` tells two copies
 * with the same revision number apart, which can happen after a backup is restored.
 */
export async function saveRemoteUsers(
  users: UserProfile[],
  baseRevision?: number,
  baseUpdatedAt?: string,
  options?: { clearRecovery?: boolean }
): Promise<SaveRemoteUsersResult> {
  try {
    const res = await fetch('./api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        users,
        baseRevision,
        baseUpdatedAt,
        ...(options?.clearRecovery ? { clearRecovery: true } : {}),
      }),
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (res.status === 409 && contentType.includes('application/json')) {
      const data = (await res.json()) as {
        state?: { users?: Partial<UserProfile>[]; revision?: number };
      } | null;
      if (data?.state && Array.isArray(data.state.users) && data.state.users.length > 0) {
        return {
          status: 'conflict',
          users: normalizeUsers(data.state.users),
          revision:
            typeof data.state.revision === 'number' && data.state.revision > 0
              ? data.state.revision
              : 1,
          meta: readRemoteMeta(data.state),
        };
      }
    }
    if (!res.ok) return { status: 'error' };
    if (contentType.includes('application/json')) {
      const data = (await res.json()) as { revision?: number } | null;
      return {
        status: 'ok',
        meta: readRemoteMeta(data),
        revision:
          typeof data?.revision === 'number' && data.revision > 0
            ? data.revision
            : (baseRevision ?? 0) + 1,
      };
    }
    return { status: 'ok', revision: (baseRevision ?? 0) + 1, meta: {} };
  } catch {
    return { status: 'error' };
  }
}

function triggerBrowserBlobDownload(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function downloadFile(content: string, filename: string, mimeType: string): void {
  if (!addonDownloadSupported) {
    triggerBrowserBlobDownload(content, filename, mimeType);
    return;
  }

  void (async () => {
    try {
      const res = await fetch('./api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ filename, mimeType, content }),
      });
      if (!res.ok) {
        triggerBrowserBlobDownload(content, filename, mimeType);
        return;
      }
      const data = (await res.json()) as { token?: string } | null;
      if (!data?.token) {
        triggerBrowserBlobDownload(content, filename, mimeType);
        return;
      }
      const a = document.createElement('a');
      a.href = `./api/download/${encodeURIComponent(data.token)}`;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      triggerBrowserBlobDownload(content, filename, mimeType);
    }
  })();
}

/**
 * Builds a filename-safe `-user-name` suffix (or '' when nothing usable remains).
 */
export function userFilenameSlug(userName?: string): string {
  if (!userName) return '';
  const cleaned = userName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned ? `-${cleaned}` : '';
}

export function exportStateAsJson(state: AppState): void {
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    app: 'PepiLog',
    data: {
      users: state.users,
      activeUserId: state.activeUserId,
    },
  };
  const dateStr = toLocalDateKey(new Date());
  downloadFile(JSON.stringify(payload, null, 2), `pepilog-backup-${dateStr}.json`, 'application/json');
}

export function exportLogsAsCsv(logs: DoseLog[], userName?: string): void {
  const headers = [
    'Timestamp',
    'Protocol',
    'Dose',
    'Unit',
    'Syringe Units (IU)',
    'Volume (mL)',
    'Route',
    'Injection Site',
    'Notes',
    'Vial ID',
    'Batch #',
  ];

  const escapeCsv = (val: string | number | undefined) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = [...logs]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .map((l) => [
      new Date(l.timestamp).toLocaleString(),
      l.protocolName,
      l.doseAmount,
      l.doseUnit,
      l.syringeUnits,
      l.volumeMl,
      l.route,
      ZONE_MAP[l.siteId]?.label ?? l.siteId,
      l.notes ?? '',
      l.vialId ?? '',
      l.batchNumber ?? '',
    ]);

  const csv = [headers.join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n');
  const dateStr = toLocalDateKey(new Date());
  downloadFile(csv, `pepilog${userFilenameSlug(userName)}-logs-${dateStr}.csv`, 'text/csv;charset=utf-8;');
}

export function exportVialHistoryAsCsv(
  vials: VialRecord[],
  logs: DoseLog[],
  userName?: string
): void {
  const headers = [
    'Vial ID',
    'Compound / Protocol',
    'Vial Size (mg)',
    'BAC Water (mL)',
    'Concentration (mg/mL)',
    'Batch / Lot #',
    'Vendor',
    'Reconstituted Date',
    'Ended Date',
    'End Reason',
    'Age (days)',
    'Doses Logged',
    'Used (mg)',
    'Notes',
  ];

  const escapeCsv = (val: string | number | undefined) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = [...vials]
    .sort((a, b) => new Date(b.reconstitutedAt).getTime() - new Date(a.reconstitutedAt).getTime())
    .map((v) => {
      const usage = computeVialUsage(v, logs);
      return [
        v.id,
        v.protocolName,
        v.vialQuantityMg,
        v.bacWaterMl,
        Number(v.concentrationMgPerMl.toFixed(4)),
        v.batchNumber ?? '',
        v.vendor ?? '',
        v.reconstitutedDate,
        v.endedAt ? toLocalDateKey(new Date(v.endedAt)) : '',
        v.endReason ?? 'active',
        usage.ageDays,
        usage.dosesLogged,
        usage.usedMg,
        v.notes ?? '',
      ];
    });

  const csv = [headers.join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n');
  const dateStr = toLocalDateKey(new Date());
  downloadFile(
    csv,
    `pepilog${userFilenameSlug(userName)}-vials-${dateStr}.csv`,
    'text/csv;charset=utf-8;'
  );
}

export type ImportedData =
  | { kind: 'multi'; users: UserProfile[]; activeUserId: string }
  | { kind: 'single'; protocols: Protocol[]; logs: DoseLog[]; disabledSites: InjectionZoneId[] };

export function parseImportedJson(
  text: string
): { ok: true; data: ImportedData } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(text);
    const source = isRecord(parsed) && isRecord(parsed.data) ? parsed.data : parsed;
    if (!isRecord(source)) {
      return { ok: false, error: 'Invalid backup format: expected a JSON object.' };
    }

    // Multi-user v2 backup
    if (Array.isArray(source.users) && source.users.length > 0) {
      const validUsers = source.users.filter(isRecord);
      if (validUsers.length === 0) {
        return { ok: false, error: 'Invalid backup format: users array contains no valid profiles.' };
      }
      const users = validUsers.map((u, idx) =>
        normalizeUser({ ...(u as Partial<UserProfile>), isSampleData: false }, idx)
      );
      const activeUserId = users.some((u: UserProfile) => u.id === source.activeUserId)
        ? (source.activeUserId as string)
        : users[0].id;
      return { ok: true, data: { kind: 'multi', users, activeUserId } };
    }

    // Legacy v1 single-user backup
    if (!Array.isArray(source.protocols) || !Array.isArray(source.logs)) {
      return { ok: false, error: 'Invalid backup format: missing users, protocols, or logs array.' };
    }
    return {
      ok: true,
      data: {
        kind: 'single',
        protocols: source.protocols.filter(isRecord) as unknown as Protocol[],
        logs: normalizeLogs(source.logs),
        disabledSites: normalizeDisabledSites(source.disabledSites),
      },
    };
  } catch {
    return { ok: false, error: 'Could not parse JSON file. Please check the file contents.' };
  }
}
