import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type {
  CalculatorPrefill,
  FrequencyType,
  MassUnit,
  Protocol,
  Route,
  SyringeSize,
} from '../types';
import { calculateReconstitution, formatNumber } from '../utils/calculations';
import { toLocalDateKey } from '../utils/schedule';
import { validateProtocolForm } from '../utils/validation';

interface ProtocolModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (protocol: Omit<Protocol, 'id'> & { id?: string }) => void;
  editingProtocol?: Protocol | null;
  prefill?: CalculatorPrefill | null;
}

const ACCENT_COLORS = ['#0d9488', '#0284c7', '#059669', '#d97706', '#4f46e5', '#e11d48'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const ProtocolModal: React.FC<ProtocolModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingProtocol,
  prefill,
}) => {
  const [name, setName] = useState('');
  const [doseAmount, setDoseAmount] = useState('250');
  const [doseUnit, setDoseUnit] = useState<MassUnit>('mcg');
  const [vialQuantityMg, setVialQuantityMg] = useState('5');
  const [remainingMg, setRemainingMg] = useState('5');
  const [bacWaterMl, setBacWaterMl] = useState('2');
  const [syringeSize, setSyringeSize] = useState<SyringeSize>(0.5);
  const [route, setRoute] = useState<Route>('SubQ');
  const [frequencyType, setFrequencyType] = useState<FrequencyType>('daily');
  const [specificDays, setSpecificDays] = useState<number[]>([1, 3, 5]);
  const [cycleOnDays, setCycleOnDays] = useState('5');
  const [cycleOffDays, setCycleOffDays] = useState('2');
  const [startDate, setStartDate] = useState(() => toLocalDateKey(new Date()));
  const [reconstitutedDate, setReconstitutedDate] = useState(() => toLocalDateKey(new Date()));
  const [notes, setNotes] = useState('');
  const [color, setColor] = useState(ACCENT_COLORS[0]);
  const [active, setActive] = useState(true);
  // Validation messages appear once the user tries to save
  const [triedSubmit, setTriedSubmit] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    // Worked out here (not from render) so a form left open past midnight isn't reset
    const todayKey = toLocalDateKey(new Date());
    setTriedSubmit(false);
    if (editingProtocol) {
      setName(editingProtocol.name);
      setDoseAmount(String(editingProtocol.doseAmount));
      setDoseUnit(editingProtocol.doseUnit);
      setVialQuantityMg(String(editingProtocol.vialQuantityMg));
      setRemainingMg(String(editingProtocol.remainingMg));
      setBacWaterMl(String(editingProtocol.bacWaterMl));
      setSyringeSize(editingProtocol.syringeSize);
      setRoute(editingProtocol.route);
      setFrequencyType(editingProtocol.frequencyType);
      setSpecificDays(editingProtocol.specificDays ?? [1, 3, 5]);
      setCycleOnDays(String(editingProtocol.cycleOnDays ?? 5));
      setCycleOffDays(String(editingProtocol.cycleOffDays ?? 2));
      setStartDate(editingProtocol.startDate);
      setReconstitutedDate(editingProtocol.reconstitutedDate);
      setNotes(editingProtocol.notes ?? '');
      setColor(editingProtocol.color);
      setActive(editingProtocol.active);
    } else if (prefill) {
      setName('');
      setDoseAmount(String(prefill.doseAmount));
      setDoseUnit(prefill.doseUnit);
      setVialQuantityMg(String(prefill.vialQuantityMg));
      setRemainingMg(String(prefill.vialQuantityMg));
      setBacWaterMl(String(prefill.bacWaterMl));
      setSyringeSize(prefill.syringeSize);
      setRoute('SubQ');
      setFrequencyType('daily');
      setSpecificDays([1, 3, 5]);
      setCycleOnDays('5');
      setCycleOffDays('2');
      setStartDate(todayKey);
      setReconstitutedDate(todayKey);
      setNotes('');
      setColor(ACCENT_COLORS[0]);
      setActive(true);
    } else {
      setName('');
      setDoseAmount('250');
      setDoseUnit('mcg');
      setVialQuantityMg('5');
      setRemainingMg('5');
      setBacWaterMl('2');
      setSyringeSize(0.5);
      setRoute('SubQ');
      setFrequencyType('daily');
      setSpecificDays([1, 3, 5]);
      setCycleOnDays('5');
      setCycleOffDays('2');
      setStartDate(todayKey);
      setReconstitutedDate(todayKey);
      setNotes('');
      setColor(ACCENT_COLORS[0]);
      setActive(true);
    }
  }, [isOpen, editingProtocol, prefill]);

  if (!isOpen) return null;

  const calc = calculateReconstitution({
    vialQuantity: parseFloat(vialQuantityMg) || 0,
    vialUnit: 'mg',
    bacWaterMl: parseFloat(bacWaterMl) || 0,
    desiredDose: parseFloat(doseAmount) || 0,
    doseUnit,
    syringeSize,
  });

  const toggleDay = (d: number) => {
    setSpecificDays((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)
    );
  };

  const errors = validateProtocolForm({
    name,
    doseAmount,
    doseUnit,
    vialQuantityMg,
    bacWaterMl,
    frequencyType,
    specificDays,
    startDate,
    reconstitutedDate,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setTriedSubmit(true);
    if (errors.length > 0 || !calc.valid) return;
    const vialMg = parseFloat(vialQuantityMg);
    const bacMl = parseFloat(bacWaterMl);
    const remMg = editingProtocol
      ? Math.max(0, Math.min(vialMg, parseFloat(remainingMg) || 0))
      : vialMg;

    onSave({
      id: editingProtocol?.id,
      name: name.trim(),
      doseAmount: parseFloat(doseAmount),
      doseUnit,
      syringeUnits: Number(calc.syringeUnits.toFixed(2)),
      volumeMl: Number(calc.volumeToDrawMl.toFixed(4)),
      syringeSize,
      route,
      frequencyType,
      specificDays: frequencyType === 'specific_days' ? specificDays : undefined,
      cycleOnDays: frequencyType === 'cycling' ? Math.max(1, parseInt(cycleOnDays, 10) || 5) : undefined,
      cycleOffDays: frequencyType === 'cycling' ? Math.max(1, parseInt(cycleOffDays, 10) || 2) : undefined,
      startDate,
      vialQuantityMg: vialMg,
      remainingMg: remMg,
      bacWaterMl: bacMl,
      reconstitutedDate,
      active,
      notes: notes.trim() || undefined,
      color,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {editingProtocol ? 'Edit Protocol' : prefill ? 'Save Calculated Protocol' : 'New Peptide Protocol'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-5">
          {/* Compound Name & Color */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
            <div className="sm:col-span-8 space-y-1.5">
              <label htmlFor="proto-name" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Compound Name *
              </label>
              <input
                id="proto-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., BPC-157, TB-500, Semaglutide"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
              />
            </div>

            <div className="sm:col-span-4 space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Tag Color
              </span>
              <div className="flex items-center gap-2 h-[42px]">
                {ACCENT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full transition-transform cursor-pointer ${
                      color === c ? 'scale-110 ring-2 ring-offset-2 ring-slate-400 dark:ring-offset-slate-900' : 'opacity-70 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Vial & Dose Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="proto-vial-mg" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Vial Size (mg)
              </label>
              <input
                id="proto-vial-mg"
                type="number"
                step="any"
                min="0.01"
                required
                value={vialQuantityMg}
                onChange={(e) => {
                  setVialQuantityMg(e.target.value);
                  if (!editingProtocol) setRemainingMg(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="proto-bac-ml" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                BAC Water (mL)
              </label>
              <input
                id="proto-bac-ml"
                type="number"
                step="0.1"
                min="0.1"
                required
                value={bacWaterMl}
                onChange={(e) => setBacWaterMl(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="proto-dose" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Dose
              </label>
              <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 overflow-hidden">
                <input
                  id="proto-dose"
                  type="number"
                  step="any"
                  min="0.01"
                  required
                  value={doseAmount}
                  onChange={(e) => setDoseAmount(e.target.value)}
                  className="w-full px-3 py-2 bg-transparent font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                />
                <select
                  value={doseUnit}
                  onChange={(e) => setDoseUnit(e.target.value as MassUnit)}
                  className="px-2 bg-white dark:bg-slate-800 border-l border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
                >
                  <option value="mcg">mcg</option>
                  <option value="mg">mg</option>
                </select>
              </div>
            </div>
          </div>

          {/* Live Calculated Draw Preview */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl bg-teal-50/70 dark:bg-teal-950/40 border border-teal-200/80 dark:border-teal-800/60 text-xs">
            <span className="font-medium text-teal-800 dark:text-teal-200">
              Auto-calculated draw:
            </span>
            <div className="flex items-center gap-3 font-mono font-semibold text-teal-900 dark:text-teal-100">
              <span>{calc.valid ? `${formatNumber(calc.syringeUnits, 1)} IU` : '—'}</span>
              <span className="text-teal-400">·</span>
              <span>{calc.valid ? `${formatNumber(calc.volumeToDrawMl, 3)} mL` : '—'}</span>
              <span className="text-teal-400">·</span>
              <span>{calc.valid ? `${calc.totalDosesPerVial} doses/vial` : '—'}</span>
            </div>
          </div>
          {editingProtocol && (
            <p className="-mt-3 text-[11px] text-slate-500 dark:text-slate-400">
              Reconstituting a fresh vial? Use <strong className="text-slate-700 dark:text-slate-200">New Vial</strong> on the protocol card to pull from Storage and keep vial history accurate.
            </p>
          )}

          {/* Route & Syringe Size */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Administration Route
              </span>
              <div className="grid grid-cols-2 gap-2">
                {(['SubQ', 'IM'] as Route[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoute(r)}
                    className={`py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                      route === r
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {r === 'SubQ' ? 'Subcutaneous (SubQ)' : 'Intramuscular (IM)'}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Syringe Size
              </span>
              <div className="grid grid-cols-3 gap-2">
                {([0.3, 0.5, 1.0] as SyringeSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setSyringeSize(sz)}
                    className={`py-2 rounded-xl border font-mono text-xs font-semibold transition-colors cursor-pointer ${
                      syringeSize === sz
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {sz} mL
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Schedule Frequency */}
          <div className="space-y-2">
            <label htmlFor="proto-freq" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Schedule Frequency
            </label>
            <select
              id="proto-freq"
              value={frequencyType}
              onChange={(e) => setFrequencyType(e.target.value as FrequencyType)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            >
              <option value="daily">Daily (1x / day)</option>
              <option value="twice_daily">Twice Daily (AM &amp; PM)</option>
              <option value="every_other_day">Every Other Day</option>
              <option value="specific_days">Specific Days of the Week</option>
              <option value="cycling">Cycling (e.g., 5 days on / 2 days off)</option>
            </select>

            {frequencyType === 'specific_days' && specificDays.length === 0 && (
              <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                Pick at least one day, or this protocol will never be scheduled.
              </p>
            )}
            {frequencyType === 'specific_days' && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {DAY_LABELS.map((label, idx) => {
                  const selected = specificDays.includes(idx);
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => toggleDay(idx)}
                      aria-pressed={selected}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-teal-600 border-teal-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}

            {frequencyType === 'cycling' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Days ON</label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={cycleOnDays}
                    onChange={(e) => setCycleOnDays(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Days OFF</label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={cycleOffDays}
                    onChange={(e) => setCycleOffDays(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Dates & Remaining */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="proto-recon-date" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Vial Reconstituted Date
              </label>
              <input
                id="proto-recon-date"
                type="date"
                value={reconstitutedDate}
                onChange={(e) => setReconstitutedDate(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="proto-start-date" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Protocol Start Date
              </label>
              <input
                id="proto-start-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {editingProtocol && (
            <div className="space-y-1.5">
              <label htmlFor="proto-rem-mg" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Remaining Vial Quantity (mg)
              </label>
              <input
                id="proto-rem-mg"
                type="number"
                step="any"
                min="0"
                max={vialQuantityMg}
                value={remainingMg}
                onChange={(e) => setRemainingMg(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
          )}

          {/* Notes */}
          <div className="space-y-1.5">
            <label htmlFor="proto-notes" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Protocol Notes (Optional)
            </label>
            <textarea
              id="proto-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Fasting window, timing instructions, storage notes..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
          </div>

          {triedSubmit && errors.length > 0 && (
            <div
              role="alert"
              id="protocol-form-errors"
              className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
              <ul className="space-y-0.5">
                {errors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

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
              id="btn-submit-protocol"
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer"
            >
              {editingProtocol ? 'Save Changes' : 'Create Protocol'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
