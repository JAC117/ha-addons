export type MassUnit = 'mg' | 'mcg';
export type SyringeSize = 0.3 | 0.5 | 1.0;
export type Route = 'SubQ' | 'IM';
export type FrequencyType =
  | 'daily'
  | 'twice_daily'
  | 'every_other_day'
  | 'specific_days'
  | 'cycling';

export type ThighQuadrant = 'uo' | 'ui' | 'lo' | 'li';

export type InjectionZoneId =
  | 'abd-lu'
  | 'abd-ru'
  | 'abd-ll'
  | 'abd-rl'
  | `thigh-l-${ThighQuadrant}`
  | `thigh-r-${ThighQuadrant}`
  | 'glute-l'
  | 'glute-r'
  | 'delt-l'
  | 'delt-r';

export type ZoneStatus = 'ready' | 'recent' | 'avoid' | 'disabled';

export interface Protocol {
  id: string;
  name: string;
  doseAmount: number;
  doseUnit: MassUnit;
  syringeUnits: number;
  volumeMl: number;
  syringeSize: SyringeSize;
  route: Route;
  frequencyType: FrequencyType;
  specificDays?: number[]; // 0 = Sun .. 6 = Sat
  cycleOnDays?: number;
  cycleOffDays?: number;
  startDate: string; // YYYY-MM-DD
  vialQuantityMg: number;
  remainingMg: number;
  bacWaterMl: number;
  reconstitutedDate: string; // YYYY-MM-DD
  /** ISO 8601 timestamp of the latest reconstitution (disambiguates same-day vial swaps). */
  reconstitutedAt?: string;
  /** ISO timestamp of the last "New Vial" reset so same-day resets are detected during sync merges (v2.3.1 compat). */
  vialResetAt?: string;
  /** Unique ID of the currently active reconstituted vial (matches VialRecord.id and DoseLog.vialId). */
  activeVialId?: string;
  /** Optional link to the active reconstituted InventoryItem in cold storage. */
  activeInventoryItemId?: string;
  /** Cached lot/batch number of the active vial for display & log stamping. */
  activeBatchNumber?: string;
  active: boolean;
  notes?: string;
  color: string;
  createdAt?: string; // ISO 8601
  updatedAt?: string; // ISO 8601
  /** Set when soft-deleted so the protocol can be restored from Protocol History. */
  deletedAt?: string; // ISO 8601
}

export interface DoseLog {
  id: string;
  protocolId: string;
  protocolName: string;
  doseAmount: number;
  doseUnit: MassUnit;
  syringeUnits: number;
  volumeMl: number;
  route: Route;
  siteId: InjectionZoneId;
  timestamp: string; // ISO 8601
  slotIndex?: number; // 0 = single/AM, 1 = PM
  /** Scheduled date (YYYY-MM-DD) this dose fulfils when it differs from the logged date (a deferred dose). */
  scheduledDateKey?: string;
  /** An extra dose taken on purpose outside the schedule: never counts toward a scheduled slot. */
  unscheduled?: boolean;
  /** ID of the reconstituted vial (VialRecord.id) this dose was drawn from. */
  vialId?: string;
  /** Snapshot of the vial's batch/lot number at log time. */
  batchNumber?: string;
  notes?: string;
}

export type DoseAdjustmentKind = 'skipped' | 'deferred';

/**
 * A user decision about one scheduled dose slot that was not (yet) logged:
 * skipped on purpose, or deferred to a later time. At most one per slot.
 */
export interface DoseAdjustment {
  /** Deterministic per slot (see doseAdjustmentId) so devices editing the same slot merge cleanly. */
  id: string;
  protocolId: string;
  /** Originally scheduled date, YYYY-MM-DD (local). */
  dateKey: string;
  slotIndex: number;
  kind: DoseAdjustmentKind;
  /** ISO 8601 time the dose was deferred to (kind === 'deferred'). */
  deferredUntil?: string;
  reason?: string;
  createdAt: string; // ISO 8601
}

export type StorageLocation = 'freezer' | 'fridge' | 'room_temp';
export type InventoryForm = 'lyophilized' | 'reconstituted' | 'diluent';
export type InventoryUnit = 'mg' | 'mcg' | 'mL';
export type InventoryItemStatus = 'active' | 'finished' | 'expired' | 'discarded';

export interface InventoryItem {
  id: string;
  name: string;
  form: InventoryForm;
  location: StorageLocation;
  quantity: number;
  strengthAmount: number;
  strengthUnit: InventoryUnit;
  batchNumber?: string;
  vendor?: string;
  expirationDate?: string; // YYYY-MM-DD
  reconstitutedDate?: string; // YYYY-MM-DD
  /** Diluent volume added when reconstituting this vial (mL). */
  bacWaterMl?: number;
  /** Source lyophilized InventoryItem ID when pulled from freezer/room-temp stock. */
  sourceItemId?: string;
  /** Optional link to the Protocol currently using this reconstituted vial. */
  protocolId?: string;
  /** Lifecycle status for reconstituted vials; omitted means 'active'. */
  status?: InventoryItemStatus;
  notes?: string;
  updatedAt: string; // ISO 8601
}

export type VialEndReason = 'finished' | 'expired' | 'discarded' | 'replaced';

export interface VialRecord {
  id: string;
  /** Linked protocol ID (omitted if reconstituted as an unlinked fridge vial). */
  protocolId?: string;
  protocolName: string;
  sourceInventoryItemId?: string;
  fridgeInventoryItemId?: string;
  diluentInventoryItemId?: string;
  diluentName?: string;
  vialQuantityMg: number;
  bacWaterMl: number;
  concentrationMgPerMl: number;
  batchNumber?: string;
  vendor?: string;
  expirationDate?: string; // YYYY-MM-DD
  reconstitutedDate: string; // YYYY-MM-DD
  reconstitutedAt: string; // ISO 8601
  endedAt?: string; // ISO 8601
  endReason?: VialEndReason;
  notes?: string;
}

export type ProtocolEventType =
  | 'created'
  | 'updated'
  | 'paused'
  | 'resumed'
  | 'vial_reconstituted'
  | 'deleted'
  | 'restored';

export interface ProtocolFieldChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface ProtocolEvent {
  id: string;
  protocolId: string;
  protocolName: string;
  type: ProtocolEventType;
  timestamp: string; // ISO 8601
  summary: string;
  changes?: ProtocolFieldChange[];
  /** Snapshot captured on deletion for reference/audit. */
  snapshot?: Protocol;
}

export interface UserProfile {
  id: string;
  name: string;
  avatarColor: string;
  protocols: Protocol[];
  logs: DoseLog[];
  disabledSites: InjectionZoneId[];
  inventory: InventoryItem[];
  doseAdjustments: DoseAdjustment[];
  vialHistory: VialRecord[];
  protocolHistory: ProtocolEvent[];
  isSampleData: boolean;
}

export interface AppState {
  users: UserProfile[];
  activeUserId: string;
  theme: 'light' | 'dark';
}

export interface CalculatorPrefill {
  vialQuantityMg: number;
  bacWaterMl: number;
  doseAmount: number;
  doseUnit: MassUnit;
  syringeSize: SyringeSize;
  syringeUnits: number;
  volumeMl: number;
}
