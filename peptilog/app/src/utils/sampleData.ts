import type { InventoryItem, UserProfile } from '../types';
import { toMg } from './calculations';
import { createSeedData } from './seedData';

/** Ids given by createSeedData. Everything the user adds gets a generated id instead. */
const isSampleId = (id: string) => id.endsWith('-sample') || id.startsWith('log-sample-');

/** Item fields that are the same however long ago the sample data was created. */
const STABLE_ITEM_FIELDS = [
  'name',
  'form',
  'location',
  'quantity',
  'strengthAmount',
  'strengthUnit',
  'batchNumber',
  'vendor',
  'notes',
] as const satisfies ReadonlyArray<keyof InventoryItem>;

/**
 * The profile without its sample data. Everything the user added is kept, and so are sample
 * entries they made their own: a sample protocol they edited, started a new vial for or logged
 * a dose with (plus the vial it uses), and sample stock they changed.
 */
export function removeSampleData(user: UserProfile): UserProfile {
  const logs = user.logs.filter((l) => !isSampleId(l.id));
  const seedUser = createSeedData().users[0];
  const seedProtocols = new Map(seedUser.protocols.map((p) => [p.id, p]));

  const madeOwnIds = new Set([
    ...logs.map((l) => l.protocolId),
    ...user.protocolHistory
      .filter((e) => !isSampleId(e.id) && (e.type === 'updated' || e.type === 'vial_reconstituted'))
      .map((e) => e.protocolId),
  ]);
  const protocols = user.protocols
    .filter((p) => !isSampleId(p.id) || (madeOwnIds.has(p.id) && !p.deletedAt))
    .map((p) => {
      // If a kept sample protocol is still on its original sample vial and remainingMg still
      // reflects the seeded demo depletion (not a custom amount the user typed), remove the demo
      // depletion too so the protocol card matches Vial History once sample logs are gone.
      const seedProto = seedProtocols.get(p.id);
      if (!seedProto || !p.activeVialId || !isSampleId(p.activeVialId)) return p;
      const realUsedMg = logs
        .filter((l) => l.protocolId === p.id && l.vialId === p.activeVialId)
        .reduce((sum, l) => sum + toMg(l.doseAmount, l.doseUnit), 0);
      const expectedFromSeed = Math.max(0, seedProto.remainingMg - realUsedMg);
      if (Math.abs(p.remainingMg - expectedFromSeed) > 1e-4) return p;
      return {
        ...p,
        remainingMg: Math.max(0, Number((p.vialQuantityMg - realUsedMg).toFixed(6))),
      };
    });
  const keptProtocolIds = new Set(protocols.map((p) => p.id));
  const isRemovedSample = (protocolId: string) =>
    isSampleId(protocolId) && !keptProtocolIds.has(protocolId);

  const usedVialIds = new Set([
    ...protocols.map((p) => p.activeVialId),
    ...logs.map((l) => l.vialId),
  ]);
  const seedItems = new Map(seedUser.inventory.map((it) => [it.id, it]));

  return {
    ...user,
    protocols,
    logs,
    inventory: user.inventory.filter((it) => {
      const seed = seedItems.get(it.id);
      return !seed || STABLE_ITEM_FIELDS.some((field) => it[field] !== seed[field]);
    }),
    doseAdjustments: user.doseAdjustments.filter((a) => !isRemovedSample(a.protocolId)),
    vialHistory: user.vialHistory.filter((v) => !isSampleId(v.id) || usedVialIds.has(v.id)),
    protocolHistory: user.protocolHistory.filter(
      (e) => !isSampleId(e.id) && !isRemovedSample(e.protocolId)
    ),
    isSampleData: false,
  };
}

/** Whether a profile holds nothing but the sample data it was created with. */
export function isUntouchedSample(user: UserProfile): boolean {
  if (!user.isSampleData) return false;
  const own = removeSampleData(user);
  return [
    own.protocols,
    own.logs,
    own.inventory,
    own.doseAdjustments,
    own.vialHistory,
    own.disabledSites,
  ].every((list) => list.length === 0);
}
