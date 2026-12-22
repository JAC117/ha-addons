import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Beaker,
  Calculator,
  Droplets,
  Info,
  PlusCircle,
  Syringe,
} from 'lucide-react';
import type { CalculatorPrefill, MassUnit, SyringeSize } from '../types';
import { calculateReconstitution, formatNumber } from '../utils/calculations';
import { SyringeGraphic } from './SyringeGraphic';

interface CalculatorViewProps {
  hasProtocols: boolean;
  onSaveToProtocol: (prefill: CalculatorPrefill) => void;
  onApplyToProtocol: (values: {
    vialQuantityMg: number;
    bacWaterMl: number;
    syringeSize: SyringeSize;
  }) => void;
}

const SYRINGE_OPTIONS: Array<{ size: SyringeSize; label: string; units: number }> = [
  { size: 0.3, label: '0.3 mL', units: 30 },
  { size: 0.5, label: '0.5 mL', units: 50 },
  { size: 1.0, label: '1.0 mL', units: 100 },
];

const QUICK_PRESETS = [
  { label: '5mg + 2mL → 250mcg', vial: 5, vialUnit: 'mg' as MassUnit, bac: 2, dose: 250, doseUnit: 'mcg' as MassUnit, syringe: 0.5 as SyringeSize },
  { label: '10mg + 2mL → 500mcg', vial: 10, vialUnit: 'mg' as MassUnit, bac: 2, dose: 500, doseUnit: 'mcg' as MassUnit, syringe: 0.5 as SyringeSize },
  { label: '5mg + 2.5mL → 200mcg', vial: 5, vialUnit: 'mg' as MassUnit, bac: 2.5, dose: 200, doseUnit: 'mcg' as MassUnit, syringe: 0.3 as SyringeSize },
  { label: '5mg + 2mL → 0.5mg', vial: 5, vialUnit: 'mg' as MassUnit, bac: 2, dose: 0.5, doseUnit: 'mg' as MassUnit, syringe: 1.0 as SyringeSize },
];

export const CalculatorView: React.FC<CalculatorViewProps> = ({
  hasProtocols,
  onSaveToProtocol,
  onApplyToProtocol,
}) => {
  const [vialQuantity, setVialQuantity] = useState<string>('5');
  const [vialUnit, setVialUnit] = useState<MassUnit>('mg');
  const [bacWaterMl, setBacWaterMl] = useState<string>('2');
  const [desiredDose, setDesiredDose] = useState<string>('250');
  const [doseUnit, setDoseUnit] = useState<MassUnit>('mcg');
  const [syringeSize, setSyringeSize] = useState<SyringeSize>(0.5);

  const result = useMemo(
    () =>
      calculateReconstitution({
        vialQuantity: parseFloat(vialQuantity) || 0,
        vialUnit,
        bacWaterMl: parseFloat(bacWaterMl) || 0,
        desiredDose: parseFloat(desiredDose) || 0,
        doseUnit,
        syringeSize,
      }),
    [vialQuantity, vialUnit, bacWaterMl, desiredDose, doseUnit, syringeSize]
  );

  const handleSave = () => {
    if (!result.valid) return;
    onSaveToProtocol({
      vialQuantityMg: Number(result.vialMg.toFixed(4)),
      bacWaterMl: parseFloat(bacWaterMl) || 2,
      doseAmount: parseFloat(desiredDose) || 0,
      doseUnit,
      syringeSize,
      syringeUnits: Number(result.syringeUnits.toFixed(2)),
      volumeMl: Number(result.volumeToDrawMl.toFixed(4)),
    });
  };

  const handleApply = () => {
    if (!result.valid) return;
    onApplyToProtocol({
      vialQuantityMg: Number(result.vialMg.toFixed(4)),
      bacWaterMl: parseFloat(bacWaterMl) || 2,
      syringeSize,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Reconstitution &amp; Dose Calculator
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Calculate exact U-100 insulin syringe draw volume, concentration, and doses per vial in real time.
          </p>
        </div>

        {/* Quick presets */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setVialQuantity(String(p.vial));
                setVialUnit(p.vialUnit);
                setBacWaterMl(String(p.bac));
                setDesiredDose(String(p.dose));
                setDoseUnit(p.doseUnit);
                setSyringeSize(p.syringe);
              }}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 hover:border-teal-500 hover:text-teal-700 dark:hover:text-teal-300 transition-colors cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Input Form */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200 border-b border-slate-100 dark:border-slate-800 pb-3">
            <Calculator className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span>Reconstitution Parameters</span>
          </div>

          {/* Vial Quantity */}
          <div className="space-y-1.5">
            <label htmlFor="calc-vial-qty" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Vial Quantity (Lyophilized Peptide)
            </label>
            <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 overflow-hidden transition-all">
              <input
                id="calc-vial-qty"
                type="number"
                min="0"
                step="any"
                value={vialQuantity}
                onChange={(e) => setVialQuantity(e.target.value)}
                placeholder="5"
                className="w-full px-3.5 py-2.5 bg-transparent font-mono text-base font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <div className="flex border-l border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1 gap-1">
                {(['mg', 'mcg'] as MassUnit[]).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setVialUnit(u)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      vialUnit === u
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Bacteriostatic Water */}
          <div className="space-y-1.5">
            <label htmlFor="calc-bac-water" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Bacteriostatic Water Added
            </label>
            <div className="flex items-center rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 overflow-hidden transition-all">
              <input
                id="calc-bac-water"
                type="number"
                min="0"
                step="0.1"
                value={bacWaterMl}
                onChange={(e) => setBacWaterMl(e.target.value)}
                placeholder="2.0"
                className="w-full px-3.5 py-2.5 bg-transparent font-mono text-base font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <span className="px-4 py-2.5 text-xs font-semibold text-slate-500 dark:text-slate-400 border-l border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                mL
              </span>
            </div>
            <div className="flex gap-1.5 pt-1">
              {[1, 1.5, 2, 2.5, 3].map((ml) => (
                <button
                  key={ml}
                  type="button"
                  onClick={() => setBacWaterMl(String(ml))}
                  className={`px-2 py-0.5 text-xs font-mono rounded-md border transition-colors cursor-pointer ${
                    parseFloat(bacWaterMl) === ml
                      ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 font-semibold'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {ml} mL
                </button>
              ))}
            </div>
          </div>

          {/* Desired Dose */}
          <div className="space-y-1.5">
            <label htmlFor="calc-desired-dose" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Desired Dose Per Administration
            </label>
            <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 overflow-hidden transition-all">
              <input
                id="calc-desired-dose"
                type="number"
                min="0"
                step="any"
                value={desiredDose}
                onChange={(e) => setDesiredDose(e.target.value)}
                placeholder="250"
                className="w-full px-3.5 py-2.5 bg-transparent font-mono text-base font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <div className="flex border-l border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1 gap-1">
                {(['mcg', 'mg'] as MassUnit[]).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setDoseUnit(u)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      doseUnit === u
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Syringe Size Selector */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              U-100 Insulin Syringe Size
            </span>
            <div className="grid grid-cols-3 gap-2">
              {SYRINGE_OPTIONS.map((opt) => {
                const active = syringeSize === opt.size;
                return (
                  <button
                    key={opt.size}
                    id={`syringe-size-${opt.units}`}
                    type="button"
                    onClick={() => setSyringeSize(opt.size)}
                    className={`flex flex-col items-center py-2.5 px-2 rounded-xl border text-center transition-all cursor-pointer ${
                      active
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200 ring-1 ring-teal-600/30'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <span className="font-mono text-sm font-semibold">{opt.label}</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">{opt.units} units</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Save / Apply Protocol Actions */}
          <div className="space-y-2">
            <button
              id="btn-save-to-protocol"
              type="button"
              disabled={!result.valid}
              onClick={handleSave}
              className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 text-white font-semibold text-sm shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Save as New Protocol</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            {hasProtocols && (
              <button
                id="btn-apply-to-protocol"
                type="button"
                disabled={!result.valid}
                onClick={handleApply}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-teal-200 dark:border-teal-800/70 bg-teal-50/70 dark:bg-teal-950/35 hover:bg-teal-100 dark:hover:bg-teal-950/60 disabled:opacity-50 text-teal-800 dark:text-teal-200 font-semibold text-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Beaker className="w-3.5 h-3.5" />
                <span>Apply to Existing Protocol (New Vial)…</span>
              </button>
            )}
          </div>
        </div>

        {/* Right: Real-time Outputs & Dynamic Syringe Visual */}
        <div className="lg:col-span-7 space-y-5">
          {/* Primary Draw Readout Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Syringe className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                <span>Draw Units</span>
              </div>
              <div className={`mt-2 font-mono text-2xl font-bold tabular-nums ${result.exceedsSyringe ? 'text-rose-600 dark:text-rose-400' : 'text-teal-700 dark:text-teal-300'}`}>
                {result.valid ? formatNumber(result.syringeUnits, 1) : '—'}
                <span className="text-xs font-medium text-slate-400 ml-1">IU</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Tick marks on syringe</div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Droplets className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>Volume</span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {result.valid ? formatNumber(result.volumeToDrawMl, 3) : '—'}
                <span className="text-xs font-medium text-slate-400 ml-1">mL</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Exact draw volume</div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Beaker className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Concentration</span>
              </div>
              <div className="mt-2 font-mono text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {result.valid ? formatNumber(result.concentrationMgPerMl, 2) : '—'}
                <span className="text-xs font-medium text-slate-400 ml-1">mg/mL</span>
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {result.valid ? `${formatNumber(result.concentrationMcgPerMl, 0)} mcg/mL` : '—'}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Info className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Total Doses</span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {result.valid ? result.totalDosesPerVial : '—'}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Full doses per vial</div>
            </div>
          </div>

          {/* Overflow warning if draw exceeds selected syringe */}
          {result.valid && result.exceedsSyringe && (
            <div className="flex items-start gap-3 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
              <div>
                <p className="font-semibold">Draw exceeds {syringeSize.toFixed(1)} mL syringe capacity</p>
                <p className="text-xs mt-0.5 opacity-90">
                  Required volume is <span className="font-mono font-semibold">{formatNumber(result.volumeToDrawMl, 3)} mL</span> ({formatNumber(result.syringeUnits, 1)} IU). Select a larger syringe or reduce bacteriostatic water volume.
                </p>
              </div>
            </div>
          )}

          {/* Dynamic SVG Syringe Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  Visual Syringe Verification
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Align the leading edge of the black rubber stopper with the{' '}
                  <span className="font-mono font-semibold text-teal-700 dark:text-teal-300">
                    {result.valid ? `${formatNumber(result.syringeUnits, 1)} IU` : '—'}
                  </span>{' '}
                  mark.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-xs font-semibold text-slate-600 dark:text-slate-300">
                U-100 · {syringeSize.toFixed(1)} mL
              </span>
            </div>

            <SyringeGraphic
              syringeSize={syringeSize}
              syringeUnits={result.syringeUnits}
              maxSyringeUnits={result.maxSyringeUnits}
              exceedsSyringe={result.exceedsSyringe}
              valid={result.valid}
            />

            {/* Formula Breakdown */}
            <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-500 dark:text-slate-400">
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-300">Total Peptide:</span>{' '}
                <span className="font-mono">{result.valid ? `${formatNumber(result.vialMg, 2)} mg (${formatNumber(result.vialMcg, 0)} mcg)` : '—'}</span>
              </div>
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-300">Per Unit (1 IU):</span>{' '}
                <span className="font-mono">
                  {result.valid ? `${formatNumber(result.concentrationMcgPerMl / 100, 1)} mcg` : '—'}
                </span>
              </div>
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-300">Syringe Fill:</span>{' '}
                <span className="font-mono">{result.valid ? `${formatNumber(result.fillPercent, 1)}%` : '—'}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
