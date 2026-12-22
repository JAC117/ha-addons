import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  Minus,
  Package,
  Plus,
  Search,
  Snowflake,
  Thermometer,
  Trash2,
} from 'lucide-react';
import type {
  InventoryForm,
  InventoryItem,
  Protocol,
  StorageLocation,
  VialEndReason,
} from '../types';
import { isActiveInventoryItem } from '../utils/reconstitution';
import {
  daysBetweenDateKeys,
  RECONSTITUTION_MAX_DAYS,
  toLocalDateKey,
} from '../utils/schedule';
import { useCurrentDate } from '../utils/useCurrentDate';

interface InventoryViewProps {
  items: InventoryItem[];
  protocols: Protocol[];
  onAddItem: () => void;
  onEditItem: (item: InventoryItem) => void;
  onDeleteItem: (id: string) => void;
  onAdjustQuantity: (id: string, delta: number) => void;
  onOpenReconstitute: (item: InventoryItem) => void;
  onEndFridgeItem: (item: InventoryItem, reason: VialEndReason) => void;
}

const LOCATION_META: Record<
  StorageLocation,
  { label: string; temp: string; badge: string; icon: React.ComponentType<{ className?: string }> }
> = {
  freezer: {
    label: 'Freezer',
    temp: '-20°C',
    badge: 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    icon: Snowflake,
  },
  fridge: {
    label: 'Fridge',
    temp: '2–8°C',
    badge: 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800',
    icon: Thermometer,
  },
  room_temp: {
    label: 'Room Temp',
    temp: 'Cool/Dark',
    badge: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    icon: Package,
  },
};

const FORM_LABELS: Record<InventoryForm, string> = {
  lyophilized: 'Lyophilized',
  reconstituted: 'Reconstituted',
  diluent: 'Diluent / Supply',
};

export const InventoryView: React.FC<InventoryViewProps> = ({
  items,
  protocols,
  onAddItem,
  onEditItem,
  onDeleteItem,
  onAdjustQuantity,
  onOpenReconstitute,
  onEndFridgeItem,
}) => {
  const today = useCurrentDate();
  const todayKey = toLocalDateKey(today);
  const [locationFilter, setLocationFilter] = useState<'all' | StorageLocation>('all');
  const [formFilter, setFormFilter] = useState<'all' | InventoryForm>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const protocolNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of protocols) map.set(p.id, p.name);
    return map;
  }, [protocols]);

  const archivedCount = useMemo(
    () => items.filter((item) => !isActiveInventoryItem(item)).length,
    [items]
  );

  const itemAlerts = useMemo(() => {
    const map = new Map<
      string,
      { isLow: boolean; isExpired: boolean; expDaysLeft: number | null; reconAgeDays: number | null; isReconOld: boolean }
    >();
    for (const item of items) {
      const active = isActiveInventoryItem(item);
      const expDaysLeft = item.expirationDate
        ? daysBetweenDateKeys(todayKey, item.expirationDate)
        : null;
      const isExpired = active && expDaysLeft !== null && expDaysLeft < 0;
      // Single reconstituted vials in the fridge are expected to have quantity === 1
      const isLow = active && item.form !== 'reconstituted' && item.quantity <= 1;
      const reconAgeDays =
        item.form === 'reconstituted' && item.reconstitutedDate
          ? Math.max(0, daysBetweenDateKeys(item.reconstitutedDate, todayKey))
          : null;
      const isReconOld = active && reconAgeDays !== null && reconAgeDays > RECONSTITUTION_MAX_DAYS;
      map.set(item.id, { isLow, isExpired, expDaysLeft, reconAgeDays, isReconOld });
    }
    return map;
  }, [items, todayKey]);

  const metrics = useMemo(() => {
    let lyophilizedVials = 0;
    let activeFridgeVials = 0;
    let diluentCount = 0;
    let alertCount = 0;

    for (const item of items) {
      const active = isActiveInventoryItem(item);
      if (!active) continue;

      if (item.form === 'lyophilized') lyophilizedVials += item.quantity;
      else if (item.form === 'reconstituted') activeFridgeVials += item.quantity;
      else diluentCount += item.quantity;

      const al = itemAlerts.get(item.id);
      if (
        al &&
        (al.isLow ||
          al.isExpired ||
          (al.expDaysLeft !== null && al.expDaysLeft <= 30) ||
          al.isReconOld)
      ) {
        alertCount++;
      }
    }

    return { lyophilizedVials, activeFridgeVials, diluentCount, alertCount };
  }, [items, itemAlerts]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (!showArchived && !isActiveInventoryItem(item)) return false;
      if (locationFilter !== 'all' && item.location !== locationFilter) return false;
      if (formFilter !== 'all' && item.form !== formFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.batchNumber ?? ''} ${item.vendor ?? ''} ${item.notes ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, locationFilter, formFilter, searchQuery, showArchived]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Cold Storage Inventory
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Track lyophilized backup vials, active reconstituted stock, lot numbers, and expirations.
          </p>
        </div>

        <button
          id="btn-add-inventory"
          type="button"
          onClick={onAddItem}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          Add Vial / Supply
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Lyophilized Stock</span>
            <Snowflake className="w-4 h-4 text-sky-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.lyophilizedVials}
            <span className="text-xs font-medium text-slate-400 ml-1">vials</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Unopened backup vials</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Active Reconstituted</span>
            <Thermometer className="w-4 h-4 text-teal-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.activeFridgeVials}
            <span className="text-xs font-medium text-slate-400 ml-1">vials</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Mixed &amp; in use (fridge)</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Diluents &amp; Supplies</span>
            <Package className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.diluentCount}
            <span className="text-xs font-medium text-slate-400 ml-1">units</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">BAC water &amp; supplies</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Stock Alerts</span>
            <AlertTriangle className={`w-4 h-4 ${metrics.alertCount > 0 ? 'text-amber-500' : 'text-slate-400'}`} />
          </div>
          <div
            className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
              metrics.alertCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {metrics.alertCount}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {metrics.alertCount > 0 ? 'Low stock or expiring soon' : 'All stock healthy'}
          </div>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-1">
          {(['all', 'freezer', 'fridge', 'room_temp'] as const).map((loc) => (
            <button
              key={loc}
              type="button"
              onClick={() => setLocationFilter(loc)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                locationFilter === loc
                  ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {loc === 'all' ? 'All Locations' : LOCATION_META[loc].label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {archivedCount > 0 && (
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="accent-teal-600"
              />
              Show finished ({archivedCount})
            </label>
          )}

          <select
            value={formFilter}
            onChange={(e) => setFormFilter(e.target.value as 'all' | InventoryForm)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-500"
          >
            <option value="all">All Forms</option>
            <option value="lyophilized">Lyophilized</option>
            <option value="reconstituted">Reconstituted</option>
            <option value="diluent">Diluent / Supply</option>
          </select>

          <div className="relative flex-1 sm:flex-initial">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search compound, lot, vendor..."
              className="w-full sm:w-52 pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
          </div>
        </div>
      </div>

      {/* Inventory Grid */}
      {filteredItems.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-10 text-center space-y-3">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {items.length === 0
              ? 'No items in cold storage yet.'
              : 'No inventory items match the current filters.'}
          </p>
          {items.length === 0 && (
            <button
              type="button"
              onClick={onAddItem}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add First Item
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredItems.map((item) => {
            const loc = LOCATION_META[item.location];
            const LocIcon = loc.icon;
            const alert = itemAlerts.get(item.id);
            const isArchived = !isActiveInventoryItem(item);
            const canPullToFridge =
              !isArchived &&
              item.form === 'lyophilized' &&
              item.strengthUnit !== 'mL' &&
              item.quantity > 0;
            const linkedProtoName = item.protocolId ? protocolNameById.get(item.protocolId) : undefined;

            return (
              <div
                key={item.id}
                className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4 ${
                  isArchived ? 'opacity-65' : ''
                }`}
              >
                <div className="space-y-3">
                  {/* Top Row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </h3>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                          {item.strengthAmount} {item.strengthUnit}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${loc.badge}`}
                        >
                          <LocIcon className="w-3 h-3" />
                          {loc.label} ({loc.temp})
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {FORM_LABELS[item.form]}
                        </span>
                        {linkedProtoName && (
                          <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/50 text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                            {linkedProtoName}
                          </span>
                        )}
                        {isArchived && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-700 text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-200">
                            {item.status}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Quantity Stepper */}
                    <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-1 shrink-0">
                      <button
                        type="button"
                        disabled={item.quantity <= 0}
                        onClick={() => onAdjustQuantity(item.id, -1)}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                        title="Decrease quantity"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="min-w-[28px] text-center font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onAdjustQuantity(item.id, 1)}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                        title="Increase quantity"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Alert Pills */}
                  {alert &&
                    (alert.isLow ||
                      alert.isExpired ||
                      (!isArchived && alert.expDaysLeft !== null && alert.expDaysLeft <= 30) ||
                      alert.isReconOld) && (
                      <div className="flex flex-wrap gap-1.5">
                        {alert.isLow && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-semibold">
                            <AlertTriangle className="w-3 h-3" />
                            {item.quantity === 0 ? 'Out of Stock' : 'Low Stock (1 left)'}
                          </span>
                        )}
                        {alert.isExpired && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                            <AlertTriangle className="w-3 h-3" />
                            Expired
                          </span>
                        )}
                        {!isArchived &&
                          !alert.isExpired &&
                          alert.expDaysLeft !== null &&
                          alert.expDaysLeft <= 30 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-semibold">
                              Exp in {alert.expDaysLeft}d
                            </span>
                          )}
                        {alert.isReconOld && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                            Reconstituted {alert.reconAgeDays}d ago (&gt;{RECONSTITUTION_MAX_DAYS}d)
                          </span>
                        )}
                      </div>
                    )}

                  {/* Metadata Details */}
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    {item.batchNumber && (
                      <div>
                        Lot: <span className="font-mono text-slate-700 dark:text-slate-300">{item.batchNumber}</span>
                      </div>
                    )}
                    {item.vendor && (
                      <div className="truncate">
                        Vendor: <span className="text-slate-700 dark:text-slate-300">{item.vendor}</span>
                      </div>
                    )}
                    {item.expirationDate && (
                      <div>
                        Exp: <span className="font-mono text-slate-700 dark:text-slate-300">{item.expirationDate}</span>
                      </div>
                    )}
                    {item.form === 'reconstituted' && item.reconstitutedDate && (
                      <div>
                        Recon: <span className="font-mono text-slate-700 dark:text-slate-300">{item.reconstitutedDate}</span>
                      </div>
                    )}
                    {item.form === 'reconstituted' && item.bacWaterMl !== undefined && (
                      <div>
                        BAC: <span className="font-mono text-slate-700 dark:text-slate-300">{item.bacWaterMl} mL</span>
                      </div>
                    )}
                  </div>

                  {item.notes && (
                    <p className="text-xs text-slate-400 dark:text-slate-500 line-clamp-2">
                      {item.notes}
                    </p>
                  )}
                </div>

                {/* Footer Actions */}
                <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canPullToFridge && (
                      <button
                        type="button"
                        onClick={() => onOpenReconstitute(item)}
                        title="Pull 1 vial, reconstitute with BAC water, and optionally link to a protocol"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" />
                        Pull 1 → Fridge
                      </button>
                    )}
                    {!isArchived && item.form === 'reconstituted' && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEndFridgeItem(item, 'finished')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Finish
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onEndFridgeItem(item, alert?.isReconOld ? 'expired' : 'discarded')
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-rose-300 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-medium cursor-pointer"
                        >
                          {alert?.isReconOld ? 'Mark Expired' : 'Discard'}
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onEditItem(item)}
                      title="Edit item"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteItem(item.id)}
                      title="Delete item"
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
    </div>
  );
};
