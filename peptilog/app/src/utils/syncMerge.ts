import type { DoseAdjustment, InjectionZoneId, InventoryItem, Protocol, UserProfile } from '../types';
import { toMg, withComputedDraw } from './calculations';
import { sameData } from './equality';
import { toLocalDateKey } from './schedule';

/**
 * Three-way merge used when a save to the Home Assistant add-on is rejected with a
 * conflict (another device saved first). Starting from `base` (the last state both sides
 * agreed on), changes made on this device (`local`) are re-applied on top of the newer
 * server copy (`remote`) so neither device's doses, protocols or inventory are lost.
 *
 * Rules, per entity id:
 * - unchanged locally → take the remote version (including remote deletions)
 * - changed locally, unchanged remotely → take the local version
 * - changed on both sides → merge field by field; counters such as a vial's remainingMg
 *   or an inventory quantity combine both sides' deltas
 * - added on either side → keep it (skip/defer entries are keyed per dose slot)
 * - deleted locally → drop it; deleted remotely but edited locally → keep the local edit
 */

type Rec = Record<string, unknown>;

function mergeFields<T extends object>(
  base: T,
  local: T,
  remote: T,
  counterFields: readonly string[] = []
): T {
  const b = base as Rec;
  const l = local as Rec;
  const r = remote as Rec;
  const result: Rec = { ...r };
  const keys = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]);
  for (const key of keys) {
    if (sameData(l[key], b[key])) continue; // not changed locally: remote value stands
    const bv = b[key];
    const lv = l[key];
    const rv = r[key];
    if (
      counterFields.includes(key) &&
      typeof bv === 'number' &&
      typeof lv === 'number' &&
      typeof rv === 'number'
    ) {
      result[key] = Number((rv + (lv - bv)).toFixed(6));
      continue;
    }
    if (lv === undefined) {
      delete result[key];
    } else {
      result[key] = lv;
    }
  }
  return result as T;
}

function mergeEntityList<T extends { id: string }>(
  base: T[],
  local: T[],
  remote: T[],
  mergeItem: (b: T, l: T, r: T) => T,
  newLocalPlacement: 'prepend' | 'append'
): T[] {
  const baseMap = new Map(base.map((x) => [x.id, x]));
  const localMap = new Map(local.map((x) => [x.id, x]));
  const remoteIds = new Set(remote.map((x) => x.id));

  const merged: T[] = [];
  for (const r of remote) {
    const b = baseMap.get(r.id);
    const l = localMap.get(r.id);
    if (!l) {
      // Deleted locally (drop) or added remotely (keep)
      if (!b) merged.push(r);
      continue;
    }
    if (!b) {
      // Added on both sides with the same id: prefer this device's copy
      merged.push(l);
    } else if (sameData(l, b)) {
      merged.push(r);
    } else if (sameData(r, b)) {
      merged.push(l);
    } else {
      merged.push(mergeItem(b, l, r));
    }
  }

  const localOnly = local.filter((l) => {
    if (remoteIds.has(l.id)) return false;
    const b = baseMap.get(l.id);
    // Added locally, or edited locally after a remote deletion
    return !b || !sameData(l, b);
  });

  return newLocalPlacement === 'prepend' ? [...localOnly, ...merged] : [...merged, ...localOnly];
}

/** What describes a protocol's current vial. These always come from one device, never mixed. */
const VIAL_FIELDS = [
  'vialQuantityMg',
  'remainingMg',
  'bacWaterMl',
  'reconstitutedDate',
  'reconstitutedAt',
  'vialResetAt',
  'activeVialId',
  'activeInventoryItemId',
  'activeBatchNumber',
] as const satisfies ReadonlyArray<keyof Protocol>;

/** Whether `p` moved to a new vial since `base` (rather than, say, having its date corrected). */
function startedNewVial(base: Protocol, p: Protocol): boolean {
  if (p.vialResetAt !== base.vialResetAt) return true;
  if (p.activeVialId) return p.activeVialId !== base.activeVialId;
  // Data from before vials had ids: a new date is the only sign of a new vial
  return p.reconstitutedDate !== base.reconstitutedDate;
}

function mergeProtocol(b: Protocol, l: Protocol, r: Protocol): Protocol {
  const newVial = startedNewVial(b, l) ? l : startedNewVial(b, r) ? r : null;
  // Combine vial deductions from both devices only while both still track the same vial
  const merged = mergeFields(b, l, r, newVial ? [] : ['remainingMg']);
  if (newVial) {
    const target = merged as unknown as Rec;
    for (const field of VIAL_FIELDS) {
      if (newVial[field] === undefined) delete target[field];
      else target[field] = newVial[field];
    }
  }
  merged.remainingMg = Math.min(
    Math.max(0, merged.remainingMg),
    Math.max(merged.vialQuantityMg, 0)
  );
  // The dose may come from one device and the vial from the other, so neither device's stored
  // draw can be trusted for the combination
  return withComputedDraw(merged);
}

function mergeDoseAdjustment(
  b: DoseAdjustment,
  l: DoseAdjustment,
  r: DoseAdjustment
): DoseAdjustment {
  // When both devices edited the same slot and disagree on skipped vs. deferred, take this
  // device's complete decision rather than mixing fields (e.g. a skipped slot with a future deferredUntil).
  if (l.kind !== r.kind) return l;
  return mergeFields(b, l, r);
}

function mergeInventoryItem(b: InventoryItem, l: InventoryItem, r: InventoryItem): InventoryItem {
  const merged = mergeFields(b, l, r, ['quantity']);
  merged.quantity = Math.max(0, merged.quantity);
  return merged;
}

function mergeSiteSet(
  base: InjectionZoneId[],
  local: InjectionZoneId[],
  remote: InjectionZoneId[]
): InjectionZoneId[] {
  const baseSet = new Set(base);
  const localSet = new Set(local);
  const result = remote.filter((s) => localSet.has(s) || !baseSet.has(s));
  for (const s of local) {
    if (!baseSet.has(s) && !result.includes(s)) result.push(s);
  }
  return result;
}

/**
 * Both devices started a new vial for the same protocol before syncing: mergeProtocol keeps
 * one device's vial (the winner). The other device's vial record is closed as "replaced", and
 * the doses it logged against that vial are moved to the winner and deducted from it, so the
 * remaining amount reflects doses taken on both devices.
 */
function reconcileConcurrentVialResets(
  b: UserProfile,
  l: UserProfile,
  r: UserProfile,
  merged: UserProfile
): UserProfile {
  const byId = (list: Protocol[] | undefined) => new Map((list ?? []).map((p) => [p.id, p]));
  const baseProtocols = byId(b.protocols);
  const localProtocols = byId(l.protocols);
  const remoteProtocols = byId(r.protocols);

  let { logs, protocols, vialHistory, inventory } = merged;
  for (const p of merged.protocols) {
    const bp = baseProtocols.get(p.id);
    const lp = localProtocols.get(p.id);
    const rp = remoteProtocols.get(p.id);
    if (!bp || !lp || !rp || !p.activeVialId) continue;
    const localNew = Boolean(lp.activeVialId) && lp.activeVialId !== bp.activeVialId;
    const remoteNew = Boolean(rp.activeVialId) && rp.activeVialId !== bp.activeVialId;
    if (!localNew || !remoteNew || lp.activeVialId === rp.activeVialId) continue;

    const winnerId = p.activeVialId;
    const loserProto = winnerId === lp.activeVialId ? rp : lp;
    const loserId = loserProto.activeVialId!;
    const loserVialRecord = vialHistory.find((v) => v.id === loserId);
    const loserFridgeItemId =
      loserVialRecord?.fridgeInventoryItemId ?? loserProto.activeInventoryItemId;
    const endedAt = p.reconstitutedAt ?? new Date().toISOString();
    let movedMg = 0;
    logs = logs.map((log) => {
      if (log.vialId !== loserId) return log;
      movedMg += toMg(log.doseAmount, log.doseUnit);
      const { batchNumber: _loserBatch, ...rest } = log;
      void _loserBatch;
      return {
        ...rest,
        vialId: winnerId,
        ...(p.activeBatchNumber ? { batchNumber: p.activeBatchNumber } : {}),
      };
    });
    if (movedMg > 0) {
      protocols = protocols.map((x) =>
        x.id === p.id
          ? { ...x, remainingMg: Math.max(0, Number((x.remainingMg - movedMg).toFixed(6))) }
          : x
      );
    }
    vialHistory = vialHistory.map((v) =>
      v.id === loserId && !v.endedAt
        ? { ...v, endedAt, endReason: 'replaced' }
        : v
    );
    if (
      loserFridgeItemId &&
      loserFridgeItemId !== p.activeInventoryItemId &&
      loserFridgeItemId !== bp.activeInventoryItemId
    ) {
      inventory = inventory.map((it) =>
        it.id === loserFridgeItemId && (!it.status || it.status === 'active')
          ? { ...it, status: 'finished', updatedAt: endedAt }
          : it
      );
    }
  }
  return { ...merged, logs, protocols, vialHistory, inventory };
}

function mergeUser(b: UserProfile, l: UserProfile, r: UserProfile): UserProfile {
  const scalars = mergeFields(b, l, r);
  const merged: UserProfile = {
    ...scalars,
    protocols: mergeEntityList(b.protocols, l.protocols, r.protocols, mergeProtocol, 'append'),
    logs: mergeEntityList(b.logs, l.logs, r.logs, (bb, ll, rr) => mergeFields(bb, ll, rr), 'prepend'),
    inventory: mergeEntityList(b.inventory, l.inventory, r.inventory, mergeInventoryItem, 'append'),
    disabledSites: mergeSiteSet(b.disabledSites, l.disabledSites, r.disabledSites),
    // Ids are deterministic per dose slot, so a skip/defer of the same slot on both devices
    // merges cleanly instead of duplicating. Older data may predate this field.
    doseAdjustments: mergeEntityList(
      b.doseAdjustments ?? [],
      l.doseAdjustments ?? [],
      r.doseAdjustments ?? [],
      mergeDoseAdjustment,
      'append'
    ),
    vialHistory: mergeEntityList(
      b.vialHistory ?? [],
      l.vialHistory ?? [],
      r.vialHistory ?? [],
      (bb, ll, rr) => mergeFields(bb, ll, rr),
      'prepend'
    ),
    protocolHistory: mergeEntityList(
      b.protocolHistory ?? [],
      l.protocolHistory ?? [],
      r.protocolHistory ?? [],
      (bb, ll, rr) => mergeFields(bb, ll, rr),
      'prepend'
    ),
  };
  return reconcileConcurrentVialResets(b, l, r, merged);
}

/**
 * A merge base for when the add-on lost its latest writes (it fell back to its backup file) and
 * other devices have saved since. Leaves out everything the server no longer has, so what this
 * device still holds counts as added here instead of deleted there, and adds back the mg of any
 * lost doses onto the base protocol so three-way merge deducts them from the server's vial too.
 */
export function withoutLostWrites(base: UserProfile[], remote: UserProfile[]): UserProfile[] {
  const remoteById = new Map(remote.map((u) => [u.id, u]));
  const stillThere = <T extends { id: string }>(list: T[], remoteList: T[]): T[] => {
    const ids = new Set(remoteList.map((x) => x.id));
    return list.filter((x) => ids.has(x.id));
  };
  return base.flatMap((u) => {
    const r = remoteById.get(u.id);
    if (!r) return [];
    const remoteLogIds = new Set(r.logs.map((l) => l.id));
    const lostLogs = u.logs.filter((l) => !remoteLogIds.has(l.id));
    const baseProtocols = stillThere(u.protocols, r.protocols).map((p) => {
      let lostMg = 0;
      for (const log of lostLogs) {
        if (log.protocolId !== p.id) continue;
        const belongsToCurrent =
          log.vialId && p.activeVialId
            ? log.vialId === p.activeVialId
            : (() => {
                const taken = new Date(log.timestamp);
                return !Number.isNaN(taken.getTime()) && toLocalDateKey(taken) >= p.reconstitutedDate;
              })();
        if (belongsToCurrent) {
          lostMg += toMg(log.doseAmount, log.doseUnit);
        }
      }
      if (lostMg <= 0) return p;
      return {
        ...p,
        remainingMg: Math.min(
          Math.max(p.vialQuantityMg, 0),
          Number((p.remainingMg + lostMg).toFixed(6))
        ),
      };
    });
    return [
      {
        ...u,
        protocols: baseProtocols,
        logs: stillThere(u.logs, r.logs),
        inventory: stillThere(u.inventory, r.inventory),
        doseAdjustments: stillThere(u.doseAdjustments, r.doseAdjustments),
        vialHistory: stillThere(u.vialHistory, r.vialHistory),
        protocolHistory: stillThere(u.protocolHistory, r.protocolHistory),
      },
    ];
  });
}

export function mergeUsersThreeWay(
  base: UserProfile[],
  local: UserProfile[],
  remote: UserProfile[]
): UserProfile[] {
  const merged = mergeEntityList(base, local, remote, mergeUser, 'append');
  return merged.length > 0 ? merged : remote;
}
