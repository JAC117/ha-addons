import type { AppState, DoseLog, InjectionZoneId, Protocol } from '../types';
import { toLocalDateKey } from './schedule';

function daysAgoDate(daysAgo: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d;
}

export function createSeedData(): AppState {
  const today = new Date();
  const startDate14 = toLocalDateKey(daysAgoDate(14, 8));
  const reconBpc = toLocalDateKey(daysAgoDate(11, 8));
  // Reconstituted 30 days ago to demonstrate >28-day reconstitution warning
  const reconIpa = toLocalDateKey(daysAgoDate(30, 8));

  const bpcId = 'proto-bpc157-sample';
  const ipaId = 'proto-ipamorelin-sample';
  const bpcVialId = 'vial-bpc157-active-sample';
  const bpcPrevVialId = 'vial-bpc157-prev-sample';
  const ipaVialId = 'vial-ipa-active-sample';
  const bpcReconIso = daysAgoDate(11, 8).toISOString();
  const ipaReconIso = daysAgoDate(30, 8).toISOString();
  const createdIso = daysAgoDate(14, 8).toISOString();

  const protocols: Protocol[] = [
    {
      id: bpcId,
      name: 'BPC-157',
      doseAmount: 250,
      doseUnit: 'mcg',
      syringeUnits: 10,
      volumeMl: 0.1,
      syringeSize: 0.5,
      route: 'SubQ',
      frequencyType: 'twice_daily',
      startDate: startDate14,
      vialQuantityMg: 5,
      remainingMg: 1.25, // 5 doses remaining
      bacWaterMl: 2.0,
      reconstitutedDate: reconBpc,
      reconstitutedAt: bpcReconIso,
      activeVialId: bpcVialId,
      activeBatchNumber: 'BPC-2609',
      active: true,
      notes: '250 mcg AM & PM SubQ. Fasted 30m before breakfast and before bed.',
      color: '#0d9488',
      createdAt: createdIso,
      updatedAt: bpcReconIso,
    },
    {
      id: ipaId,
      name: 'Ipamorelin',
      doseAmount: 200,
      doseUnit: 'mcg',
      syringeUnits: 8,
      volumeMl: 0.08,
      syringeSize: 0.5,
      route: 'SubQ',
      frequencyType: 'cycling',
      cycleOnDays: 5,
      cycleOffDays: 2,
      startDate: startDate14,
      vialQuantityMg: 5,
      remainingMg: 0.6, // 3 doses remaining (triggers low vial alert too!)
      bacWaterMl: 2.0,
      reconstitutedDate: reconIpa,
      reconstitutedAt: ipaReconIso,
      activeVialId: ipaVialId,
      activeBatchNumber: 'IPA-2604',
      active: true,
      notes: '5 days on / 2 days off. Administer pre-sleep, at least 2h post-meal.',
      color: '#0284c7',
      createdAt: createdIso,
      updatedAt: ipaReconIso,
    },
  ];

  // 10 days of sample injection logs across varied zones so Green (>7d), Yellow (3-7d), and Red (<72h) show immediately
  const sampleEntries: Array<{
    daysAgo: number;
    hour: number;
    minute: number;
    proto: 'bpc' | 'ipa';
    siteId: InjectionZoneId;
    slotIndex: number;
    notes?: string;
  }> = [
    { daysAgo: 10, hour: 7, minute: 30, proto: 'bpc', siteId: 'abd-lu', slotIndex: 0, notes: 'Fasted AM draw, zero irritation.' },
    { daysAgo: 10, hour: 21, minute: 15, proto: 'bpc', siteId: 'abd-ru', slotIndex: 1 },
    { daysAgo: 10, hour: 22, minute: 0, proto: 'ipa', siteId: 'thigh-l-uo', slotIndex: 0, notes: 'Deep sleep quality improved.' },

    { daysAgo: 9, hour: 7, minute: 45, proto: 'bpc', siteId: 'abd-ll', slotIndex: 0 },
    { daysAgo: 9, hour: 21, minute: 10, proto: 'bpc', siteId: 'abd-rl', slotIndex: 1 },
    { daysAgo: 9, hour: 22, minute: 5, proto: 'ipa', siteId: 'thigh-r-uo', slotIndex: 0 },

    { daysAgo: 8, hour: 8, minute: 0, proto: 'bpc', siteId: 'glute-l', slotIndex: 0, notes: 'Smooth SubQ pin.' },
    { daysAgo: 8, hour: 21, minute: 30, proto: 'bpc', siteId: 'glute-r', slotIndex: 1 },

    // Day 7 ago (missed PM BPC to show partial day on heatmap)
    { daysAgo: 7, hour: 7, minute: 50, proto: 'bpc', siteId: 'delt-l', slotIndex: 0, notes: 'Travel morning, missed evening dose.' },

    { daysAgo: 6, hour: 7, minute: 30, proto: 'bpc', siteId: 'thigh-l-ui', slotIndex: 0 },
    { daysAgo: 6, hour: 21, minute: 20, proto: 'bpc', siteId: 'thigh-r-ui', slotIndex: 1 },
    { daysAgo: 6, hour: 22, minute: 10, proto: 'ipa', siteId: 'delt-r', slotIndex: 0, notes: 'Fasted 2.5h before bed.' },

    { daysAgo: 5, hour: 7, minute: 35, proto: 'bpc', siteId: 'thigh-l-lo', slotIndex: 0 },
    { daysAgo: 5, hour: 21, minute: 15, proto: 'bpc', siteId: 'thigh-r-lo', slotIndex: 1 },
    { daysAgo: 5, hour: 22, minute: 0, proto: 'ipa', siteId: 'thigh-l-li', slotIndex: 0 },

    { daysAgo: 4, hour: 7, minute: 40, proto: 'bpc', siteId: 'abd-lu', slotIndex: 0, notes: 'Mild transient redness, resolved in 15m.' },
    { daysAgo: 4, hour: 21, minute: 0, proto: 'bpc', siteId: 'abd-ru', slotIndex: 1 },
    { daysAgo: 4, hour: 22, minute: 15, proto: 'ipa', siteId: 'glute-l', slotIndex: 0 },

    { daysAgo: 3, hour: 7, minute: 55, proto: 'bpc', siteId: 'thigh-r-li', slotIndex: 0 },
    { daysAgo: 3, hour: 21, minute: 10, proto: 'bpc', siteId: 'glute-r', slotIndex: 1 },

    // Last 72 hours (Red zones)
    { daysAgo: 2, hour: 7, minute: 30, proto: 'bpc', siteId: 'abd-ll', slotIndex: 0, notes: 'Fasted AM, shoulder feeling noticeably better.' },
    { daysAgo: 2, hour: 21, minute: 20, proto: 'bpc', siteId: 'thigh-l-uo', slotIndex: 1 },
    { daysAgo: 2, hour: 22, minute: 5, proto: 'ipa', siteId: 'thigh-r-uo', slotIndex: 0 },

    { daysAgo: 1, hour: 7, minute: 45, proto: 'bpc', siteId: 'thigh-l-lo', slotIndex: 0 },
    { daysAgo: 1, hour: 21, minute: 15, proto: 'bpc', siteId: 'thigh-r-lo', slotIndex: 1 },
    { daysAgo: 1, hour: 22, minute: 0, proto: 'ipa', siteId: 'delt-l', slotIndex: 0, notes: 'Pre-sleep fasted.' },

    // Today AM already logged so user sees both completed & pending slots on Today's Checklist
    { daysAgo: 0, hour: Math.max(6, Math.min(8, today.getHours() - 1)), minute: 30, proto: 'bpc', siteId: 'abd-rl', slotIndex: 0, notes: 'Morning fasted dose logged.' },
  ];

  const logs: DoseLog[] = sampleEntries.map((entry, idx) => {
    const p = entry.proto === 'bpc' ? protocols[0] : protocols[1];
    return {
      id: `log-sample-${idx + 1}`,
      protocolId: p.id,
      protocolName: p.name,
      doseAmount: p.doseAmount,
      doseUnit: p.doseUnit,
      syringeUnits: p.syringeUnits,
      volumeMl: p.volumeMl,
      route: p.route,
      siteId: entry.siteId,
      timestamp: daysAgoDate(entry.daysAgo, entry.hour, entry.minute).toISOString(),
      slotIndex: entry.slotIndex,
      vialId: p.activeVialId,
      batchNumber: p.activeBatchNumber,
      notes: entry.notes,
    };
  });

  const futureDate = (daysAhead: number) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    return toLocalDateKey(d);
  };

  const inventory: AppState['users'][number]['inventory'] = [
    {
      id: 'inv-bpc157-sample',
      name: 'BPC-157',
      form: 'lyophilized',
      location: 'freezer',
      quantity: 4,
      strengthAmount: 5,
      strengthUnit: 'mg',
      batchNumber: 'BPC-2609',
      vendor: 'Peptide Sciences',
      expirationDate: futureDate(420),
      notes: 'Freezer Box A · Top shelf (-20°C)',
      updatedAt: today.toISOString(),
    },
    {
      id: 'inv-ipa-sample',
      name: 'Ipamorelin',
      form: 'lyophilized',
      location: 'freezer',
      quantity: 1,
      strengthAmount: 5,
      strengthUnit: 'mg',
      batchNumber: 'IPA-2604',
      vendor: 'Peptide Sciences',
      expirationDate: futureDate(22),
      notes: 'Last lyophilized vial in Freezer Box A',
      updatedAt: today.toISOString(),
    },
    {
      id: 'inv-bac-sample',
      name: 'Bacteriostatic Water (0.9% BA)',
      form: 'diluent',
      location: 'fridge',
      quantity: 2,
      strengthAmount: 30,
      strengthUnit: 'mL',
      batchNumber: 'HOSP-8812',
      vendor: 'Hospira',
      expirationDate: futureDate(300),
      notes: 'Fridge door rack (2–8°C)',
      updatedAt: today.toISOString(),
    },
  ];

  const vialHistory: AppState['users'][number]['vialHistory'] = [
    {
      id: bpcVialId,
      protocolId: bpcId,
      protocolName: 'BPC-157',
      sourceInventoryItemId: 'inv-bpc157-sample',
      diluentInventoryItemId: 'inv-bac-sample',
      diluentName: 'Bacteriostatic Water (0.9% BA)',
      vialQuantityMg: 5,
      bacWaterMl: 2,
      concentrationMgPerMl: 2.5,
      batchNumber: 'BPC-2609',
      vendor: 'Peptide Sciences',
      expirationDate: futureDate(420),
      reconstitutedDate: reconBpc,
      reconstitutedAt: bpcReconIso,
    },
    {
      id: ipaVialId,
      protocolId: ipaId,
      protocolName: 'Ipamorelin',
      sourceInventoryItemId: 'inv-ipa-sample',
      diluentInventoryItemId: 'inv-bac-sample',
      diluentName: 'Bacteriostatic Water (0.9% BA)',
      vialQuantityMg: 5,
      bacWaterMl: 2,
      concentrationMgPerMl: 2.5,
      batchNumber: 'IPA-2604',
      vendor: 'Peptide Sciences',
      expirationDate: futureDate(22),
      reconstitutedDate: reconIpa,
      reconstitutedAt: ipaReconIso,
    },
    {
      id: bpcPrevVialId,
      protocolId: bpcId,
      protocolName: 'BPC-157',
      vialQuantityMg: 5,
      bacWaterMl: 2,
      concentrationMgPerMl: 2.5,
      batchNumber: 'BPC-2511',
      vendor: 'Peptide Sciences',
      reconstitutedDate: toLocalDateKey(daysAgoDate(32, 8)),
      reconstitutedAt: daysAgoDate(32, 8).toISOString(),
      endedAt: bpcReconIso,
      endReason: 'finished',
      notes: 'Previous vial finished cleanly.',
    },
  ];

  const protocolHistory: AppState['users'][number]['protocolHistory'] = [
    {
      id: 'pevt-bpc-recon-sample',
      protocolId: bpcId,
      protocolName: 'BPC-157',
      type: 'vial_reconstituted',
      timestamp: bpcReconIso,
      summary: 'Reconstituted 5 mg vial with 2 mL BAC water (lot BPC-2609)',
    },
    {
      id: 'pevt-ipa-created-sample',
      protocolId: ipaId,
      protocolName: 'Ipamorelin',
      type: 'created',
      timestamp: createdIso,
      summary: 'Created protocol · 200 mcg (5d On / 2d Off · SubQ)',
    },
    {
      id: 'pevt-bpc-created-sample',
      protocolId: bpcId,
      protocolName: 'BPC-157',
      type: 'created',
      timestamp: createdIso,
      summary: 'Created protocol · 250 mcg (Twice Daily · SubQ)',
    },
  ];

  const defaultUserId = 'user-default';
  return {
    users: [
      {
        id: defaultUserId,
        name: 'Primary User',
        avatarColor: '#0d9488',
        protocols,
        logs,
        disabledSites: [],
        inventory,
        doseAdjustments: [],
        vialHistory,
        protocolHistory,
        isSampleData: true,
      },
    ],
    activeUserId: defaultUserId,
    theme: 'light',
  };
}
