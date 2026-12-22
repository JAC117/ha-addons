import React, { useEffect, useState } from 'react';
import { Snowflake, Thermometer, Package, X } from 'lucide-react';
import type {
  InventoryForm,
  InventoryItem,
  InventoryUnit,
  StorageLocation,
} from '../types';
import { toLocalDateKey } from '../utils/schedule';

interface InventoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingItem?: InventoryItem | null;
  onSave: (item: Omit<InventoryItem, 'id' | 'updatedAt'> & { id?: string }) => void;
}

const LOCATION_OPTIONS: Array<{
  id: StorageLocation;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'freezer', label: 'Freezer', sub: '-20°C', icon: Snowflake },
  { id: 'fridge', label: 'Fridge', sub: '2–8°C', icon: Thermometer },
  { id: 'room_temp', label: 'Room Temp', sub: 'Cool/Dark', icon: Package },
];

export const InventoryModal: React.FC<InventoryModalProps> = ({
  isOpen,
  onClose,
  editingItem,
  onSave,
}) => {

  const [name, setName] = useState('');
  const [form, setForm] = useState<InventoryForm>('lyophilized');
  const [location, setLocation] = useState<StorageLocation>('freezer');
  const [quantity, setQuantity] = useState('1');
  const [strengthAmount, setStrengthAmount] = useState('5');
  const [strengthUnit, setStrengthUnit] = useState<InventoryUnit>('mg');
  const [batchNumber, setBatchNumber] = useState('');
  const [vendor, setVendor] = useState('');
  const [expirationDate, setExpirationDate] = useState('');
  const [reconstitutedDate, setReconstitutedDate] = useState(() => toLocalDateKey(new Date()));
  const [bacWaterMl, setBacWaterMl] = useState('');
  const [notes, setNotes] = useState('');
  const [strengthError, setStrengthError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    // Worked out here (not from render) so a form left open past midnight isn't reset
    const todayKey = toLocalDateKey(new Date());
    setStrengthError('');
    if (editingItem) {
      setName(editingItem.name);
      setForm(editingItem.form);
      setLocation(editingItem.location);
      setQuantity(String(editingItem.quantity));
      setStrengthAmount(String(editingItem.strengthAmount));
      setStrengthUnit(editingItem.strengthUnit);
      setBatchNumber(editingItem.batchNumber ?? '');
      setVendor(editingItem.vendor ?? '');
      setExpirationDate(editingItem.expirationDate ?? '');
      setReconstitutedDate(editingItem.reconstitutedDate ?? todayKey);
      setBacWaterMl(editingItem.bacWaterMl !== undefined ? String(editingItem.bacWaterMl) : '');
      setNotes(editingItem.notes ?? '');
    } else {
      setName('');
      setForm('lyophilized');
      setLocation('freezer');
      setQuantity('1');
      setStrengthAmount('5');
      setStrengthUnit('mg');
      setBatchNumber('');
      setVendor('');
      setExpirationDate('');
      setReconstitutedDate(todayKey);
      setBacWaterMl('');
      setNotes('');
    }
  }, [isOpen, editingItem]);

  if (!isOpen) return null;

  const handleFormChange = (nextForm: InventoryForm) => {
    setForm(nextForm);
    if (!editingItem) {
      if (nextForm === 'lyophilized') {
        setLocation('freezer');
        if (strengthUnit === 'mL') setStrengthUnit('mg');
      } else if (nextForm === 'reconstituted') {
        setLocation('fridge');
        if (strengthUnit === 'mL') setStrengthUnit('mg');
      } else {
        setLocation('fridge');
        setStrengthUnit('mL');
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const parsedStrength = parseFloat(strengthAmount);
    if (!(parsedStrength > 0)) {
      setStrengthError('Enter a strength or volume above 0.');
      return;
    }
    const parsedBac = parseFloat(bacWaterMl);
    onSave({
      id: editingItem?.id,
      name: name.trim(),
      form,
      location,
      quantity: Math.max(0, parseInt(quantity, 10) || 0),
      strengthAmount: parsedStrength,
      strengthUnit,
      batchNumber: batchNumber.trim() || undefined,
      vendor: vendor.trim() || undefined,
      expirationDate: expirationDate || undefined,
      reconstitutedDate:
        form === 'reconstituted' ? reconstitutedDate || toLocalDateKey(new Date()) : undefined,
      bacWaterMl: form === 'reconstituted' && parsedBac > 0 ? parsedBac : undefined,
      sourceItemId: editingItem?.sourceItemId,
      protocolId: editingItem?.protocolId,
      status: editingItem?.status,
      notes: notes.trim() || undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {editingItem ? 'Edit Cold Storage Item' : 'Add Cold Storage Item'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Item Name */}
          <div className="space-y-1.5">
            <label htmlFor="inv-name" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Compound / Item Name *
            </label>
            <input
              id="inv-name"
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., BPC-157, TB-500, Bacteriostatic Water"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
            />
          </div>

          {/* Form Selector */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Form / State
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'lyophilized', label: 'Lyophilized' },
                  { id: 'reconstituted', label: 'Reconstituted' },
                  { id: 'diluent', label: 'Diluent / Supply' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleFormChange(opt.id)}
                  className={`py-2 px-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    form === opt.id
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Storage Location Selector */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Storage Location
            </span>
            <div className="grid grid-cols-3 gap-2">
              {LOCATION_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = location === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLocation(opt.id)}
                    className={`flex flex-col items-center py-2.5 px-2 rounded-xl border text-center transition-colors cursor-pointer ${
                      active
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 mb-1" />
                    <span className="text-xs font-semibold">{opt.label}</span>
                    <span className="text-[10px] opacity-75">{opt.sub}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quantity & Strength */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="inv-qty" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Quantity (Vials / Units)
              </label>
              <input
                id="inv-qty"
                type="number"
                min="0"
                step="1"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="inv-strength" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Strength / Volume
              </label>
              <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 overflow-hidden">
                <input
                  id="inv-strength"
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={strengthAmount}
                  onChange={(e) => setStrengthAmount(e.target.value)}
                  className="w-full px-3 py-2.5 bg-transparent font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                />
                <select
                  value={strengthUnit}
                  onChange={(e) => setStrengthUnit(e.target.value as InventoryUnit)}
                  className="px-2.5 bg-white dark:bg-slate-800 border-l border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
                >
                  <option value="mg">mg</option>
                  <option value="mcg">mcg</option>
                  <option value="mL">mL</option>
                </select>
              </div>
              {strengthError && (
                <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                  {strengthError}
                </p>
              )}
            </div>
          </div>

          {/* Batch & Vendor */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="inv-batch" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Batch / Lot #
              </label>
              <input
                id="inv-batch"
                type="text"
                value={batchNumber}
                onChange={(e) => setBatchNumber(e.target.value)}
                placeholder="Optional"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="inv-vendor" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Vendor / Source
              </label>
              <input
                id="inv-vendor"
                type="text"
                value={vendor}
                onChange={(e) => setVendor(e.target.value)}
                placeholder="Optional"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          {/* Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="inv-exp" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Expiration Date
              </label>
              <input
                id="inv-exp"
                type="date"
                value={expirationDate}
                onChange={(e) => setExpirationDate(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            {form === 'reconstituted' && (
              <div className="space-y-1.5">
                <label htmlFor="inv-recon" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Reconstituted Date
                </label>
                <input
                  id="inv-recon"
                  type="date"
                  value={reconstitutedDate}
                  onChange={(e) => setReconstitutedDate(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                />
              </div>
            )}
          </div>

          {form === 'reconstituted' && (
            <div className="space-y-1.5">
              <label htmlFor="inv-bac" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                BAC Water Added (mL)
              </label>
              <input
                id="inv-bac"
                type="number"
                min="0"
                step="0.1"
                value={bacWaterMl}
                onChange={(e) => setBacWaterMl(e.target.value)}
                placeholder="e.g., 2.0 (Optional)"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>
          )}

          {/* Notes */}
          <div className="space-y-1.5">
            <label htmlFor="inv-notes" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Shelf / Box Notes
            </label>
            <textarea
              id="inv-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Freezer Box A Row 2, COA verified..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              id="btn-save-inventory-item"
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer"
            >
              {editingItem ? 'Save Changes' : 'Add to Storage'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
