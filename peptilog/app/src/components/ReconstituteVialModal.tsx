import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Beaker,
  CheckCircle2,
  FlaskConical,
  Snowflake,
  X,
} from 'lucide-react';
import type {
  InventoryItem,
  Protocol,
  SyringeSize,
  VialEndReason,
} from '../types';
import { calculateReconstitution, formatNumber, toMg } from '../utils/calculations';
import {
  getAvailableLyophilizedVials,
  getMatchingProtocols,
  isActiveInventoryItem,
  namesMatchCompound,
} from '../utils/reconstitution';
import {
  daysBetweenDateKeys,
  isReconstitutionExpired,
  toLocalDateKey,
} from '../utils/schedule';

export interface ReconstituteVialPayload {
  protocolId?: string;
  sourceInventoryItemId?: string;
  diluentInventoryItemId?: string;
  vialQuantityMg: number;
  bacWaterMl: number;
  reconstitutedDate: string;
  previousVialAction: 'finish' | 'keep';
  previousVialEndReason: VialEndReason;
  /** Syringe chosen in the Calculator, applied to the protocol along with the new vial. */
  syringeSize?: SyringeSize;
  notes?: string;
}

export interface ReconstituteModalContext {
  initialProtocolId?: string;
  initialInventoryItemId?: string;
  initialValues?: {
    vialQuantityMg?: number;
    bacWaterMl?: number;
    syringeSize?: SyringeSize;
  };
}

interface ReconstituteVialModalProps {
  isOpen: boolean;
  onClose: () => void;
  protocols: Protocol[];
  inventory: InventoryItem[];
  context?: ReconstituteModalContext | null;
  onConfirm: (payload: ReconstituteVialPayload) => void;
}

export const ReconstituteVialModal: React.FC<ReconstituteVialModalProps> = ({
  isOpen,
  onClose,
  protocols,
  inventory,
  context,
  onConfirm,
}) => {
  if (!isOpen) return null;
  const openKey = `${context?.initialProtocolId ?? 'none'}|${context?.initialInventoryItemId ?? 'none'}|${context?.initialValues?.vialQuantityMg ?? ''}|${context?.initialValues?.bacWaterMl ?? ''}|${context?.initialValues?.syringeSize ?? ''}`;
  return (
    <ReconstituteVialForm
      key={openKey}
      onClose={onClose}
      protocols={protocols}
      inventory={inventory}
      context={context}
      onConfirm={onConfirm}
    />
  );
};

const ReconstituteVialForm: React.FC<Omit<ReconstituteVialModalProps, 'isOpen'>> = ({
  onClose,
  protocols,
  inventory,
  context,
  onConfirm,
}) => {
  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);
  const submittingRef = useRef(false);
  // Opened from the Calculator's "Apply to Existing Protocol": its vial size, BAC water and
  // syringe are what the user wants applied, so picking a protocol must not replace them.
  const calculatorValues = context?.initialValues;
  const fromCalculator = Boolean(
    calculatorValues &&
      ((calculatorValues.vialQuantityMg ?? 0) > 0 || (calculatorValues.bacWaterMl ?? 0) > 0)
  );

  const nonDeletedProtocols = useMemo(
    () => protocols.filter((p) => !p.deletedAt),
    [protocols]
  );

  const initialSourceItem = useMemo(
    () =>
      context?.initialInventoryItemId
        ? inventory.find((i) => i.id === context.initialInventoryItemId)
        : undefined,
    [context?.initialInventoryItemId, inventory]
  );

  const [protocolId, setProtocolId] = useState<string>(() => {
    if (context?.initialProtocolId) return context.initialProtocolId;
    if (initialSourceItem) {
      const matches = getMatchingProtocols(nonDeletedProtocols, initialSourceItem.name);
      const exactMatch = matches.find((p) => namesMatchCompound(p.name, initialSourceItem.name));
      return exactMatch?.id ?? '';
    }
    return '';
  });

  const selectedProtocol = useMemo(
    () => nonDeletedProtocols.find((p) => p.id === protocolId),
    [nonDeletedProtocols, protocolId]
  );

  const availableVials = useMemo(
    () => getAvailableLyophilizedVials(inventory, selectedProtocol?.name ?? initialSourceItem?.name),
    [inventory, selectedProtocol?.name, initialSourceItem?.name]
  );

  const [sourceItemId, setSourceItemId] = useState<string>(() => {
    if (context?.initialInventoryItemId) return context.initialInventoryItemId;
    if (context?.initialProtocolId) {
      const proto = nonDeletedProtocols.find((p) => p.id === context.initialProtocolId);
      if (proto) {
        const candidates = getAvailableLyophilizedVials(inventory, proto.name);
        const match = candidates.find((i) => namesMatchCompound(i.name, proto.name));
        if (match) return match.id;
      }
    }
    return '';
  });

  // True once the user picks the storage vial themselves, rather than it following the protocol
  const [sourcePicked, setSourcePicked] = useState(false);

  const selectedSourceItem = useMemo(
    () => availableVials.find((i) => i.id === sourceItemId),
    [availableVials, sourceItemId]
  );

  const diluentItems = useMemo(
    () => inventory.filter((i) => i.form === 'diluent' && i.quantity > 0 && isActiveInventoryItem(i)),
    [inventory]
  );

  const [diluentItemId, setDiluentItemId] = useState<string>(() => diluentItems[0]?.id ?? '');

  const [vialQuantityMg, setVialQuantityMg] = useState<string>(() => {
    if (context?.initialValues?.vialQuantityMg && context.initialValues.vialQuantityMg > 0) {
      return String(context.initialValues.vialQuantityMg);
    }
    if (initialSourceItem && initialSourceItem.strengthUnit !== 'mL') {
      return String(Number(toMg(initialSourceItem.strengthAmount, initialSourceItem.strengthUnit).toFixed(4)));
    }
    if (context?.initialProtocolId) {
      const proto = nonDeletedProtocols.find((p) => p.id === context.initialProtocolId);
      if (proto) {
        const candidates = getAvailableLyophilizedVials(inventory, proto.name);
        const match = candidates.find((i) => namesMatchCompound(i.name, proto.name));
        if (match && match.strengthUnit !== 'mL') {
          return String(Number(toMg(match.strengthAmount, match.strengthUnit).toFixed(4)));
        }
        return String(proto.vialQuantityMg);
      }
    }
    return '5';
  });

  const [bacWaterMl, setBacWaterMl] = useState<string>(() => {
    if (context?.initialValues?.bacWaterMl && context.initialValues.bacWaterMl > 0) {
      return String(context.initialValues.bacWaterMl);
    }
    if (selectedProtocol) return String(selectedProtocol.bacWaterMl);
    return '2';
  });

  const [reconstitutedDate, setReconstitutedDate] = useState<string>(todayKey);
  const [previousVialAction, setPreviousVialAction] = useState<'finish' | 'keep'>('finish');
  const [previousVialEndReason, setPreviousVialEndReason] = useState<VialEndReason>(() => {
    if (selectedProtocol && isReconstitutionExpired(selectedProtocol.reconstitutedDate, todayKey)) {
      return 'expired';
    }
    return 'replaced';
  });
  const [notes, setNotes] = useState('');

  const handleProtocolChange = (nextId: string) => {
    setProtocolId(nextId);
    const nextProto = nonDeletedProtocols.find((p) => p.id === nextId);
    if (nextProto) {
      if (!fromCalculator) setBacWaterMl(String(nextProto.bacWaterMl));
      // A vial that was selected because it matched the previous protocol doesn't belong to this
      // one: taking it would use up the wrong stock and put its lot number on this vial
      const sourceIsForPreviousProtocol =
        selectedSourceItem !== undefined &&
        selectedSourceItem.id !== context?.initialInventoryItemId &&
        (!sourcePicked ||
          (selectedProtocol !== undefined &&
            namesMatchCompound(selectedSourceItem.name, selectedProtocol.name)));
      if (!selectedSourceItem || sourceIsForPreviousProtocol) {
        setSourcePicked(false);
        const candidates = getAvailableLyophilizedVials(inventory, nextProto.name);
        const match = candidates.find((i) => {
          if (!namesMatchCompound(i.name, nextProto.name)) return false;
          // When applying Calculator values, only auto-select stock whose vial size matches
          // the calculator's vial size so a different-strength vial isn't silently pulled
          if (fromCalculator && calculatorValues?.vialQuantityMg && i.strengthUnit !== 'mL') {
            return Math.abs(toMg(i.strengthAmount, i.strengthUnit) - calculatorValues.vialQuantityMg) < 1e-4;
          }
          return true;
        });
        if (match && match.strengthUnit !== 'mL') {
          setSourceItemId(match.id);
          if (!fromCalculator) {
            setVialQuantityMg(
              String(Number(toMg(match.strengthAmount, match.strengthUnit).toFixed(4)))
            );
          }
        } else {
          setSourceItemId('');
          if (!fromCalculator) setVialQuantityMg(String(nextProto.vialQuantityMg));
        }
      }
      setPreviousVialEndReason(
        isReconstitutionExpired(nextProto.reconstitutedDate, todayKey) ? 'expired' : 'replaced'
      );
    }
  };

  const handleSourceChange = (nextId: string) => {
    setSourceItemId(nextId);
    setSourcePicked(true);
    const item = availableVials.find((i) => i.id === nextId);
    if (item && item.strengthUnit !== 'mL') {
      setVialQuantityMg(String(Number(toMg(item.strengthAmount, item.strengthUnit).toFixed(4))));
    }
  };

  const parsedVialMg = parseFloat(vialQuantityMg) || 0;
  const parsedBacMl = parseFloat(bacWaterMl) || 0;

  const sourceExpDaysLeft = selectedSourceItem?.expirationDate
    ? daysBetweenDateKeys(todayKey, selectedSourceItem.expirationDate)
    : null;
  const sourceExpired = sourceExpDaysLeft !== null && sourceExpDaysLeft < 0;
  const sourceExpiringSoon = sourceExpDaysLeft !== null && sourceExpDaysLeft >= 0 && sourceExpDaysLeft <= 28;

  const activeSyringeSize: SyringeSize =
    (fromCalculator ? calculatorValues?.syringeSize : undefined) ??
    selectedProtocol?.syringeSize ??
    0.5;

  const calc = useMemo(() => {
    const desiredDose = selectedProtocol?.doseAmount ?? 250;
    const doseUnit = selectedProtocol?.doseUnit ?? 'mcg';
    return calculateReconstitution({
      vialQuantity: parsedVialMg,
      vialUnit: 'mg',
      bacWaterMl: parsedBacMl,
      desiredDose,
      doseUnit,
      syringeSize: activeSyringeSize,
    });
  }, [parsedVialMg, parsedBacMl, selectedProtocol, activeSyringeSize]);

  const drawChanged = Boolean(
    selectedProtocol &&
      calc.valid &&
      Math.abs(calc.syringeUnits - selectedProtocol.syringeUnits) > 0.05
  );

  const canSubmit =
    parsedVialMg > 0 &&
    parsedBacMl > 0 &&
    Boolean(reconstitutedDate) &&
    (Boolean(selectedProtocol) || Boolean(selectedSourceItem));

  const sortedProtocols = useMemo(() => {
    if (selectedSourceItem) return getMatchingProtocols(nonDeletedProtocols, selectedSourceItem.name);
    return nonDeletedProtocols;
  }, [nonDeletedProtocols, selectedSourceItem]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    onConfirm({
      protocolId: selectedProtocol?.id,
      sourceInventoryItemId: selectedSourceItem?.id,
      diluentInventoryItemId: diluentItemId || undefined,
      vialQuantityMg: parsedVialMg,
      bacWaterMl: parsedBacMl,
      reconstitutedDate,
      previousVialAction,
      previousVialEndReason,
      ...(fromCalculator && calculatorValues?.syringeSize
        ? { syringeSize: calculatorValues.syringeSize }
        : {}),
      notes: notes.trim() || undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="recon-modal-title"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <FlaskConical className="w-5 h-5 text-teal-600 dark:text-teal-400" />
            <div>
              <h2
                id="recon-modal-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Reconstitute New Vial
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Link protocol, cold storage stock, and vial history in one step.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Target Protocol */}
          <div className="space-y-1.5">
            <label
              htmlFor="recon-protocol"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
            >
              Link to Protocol
            </label>
            <select
              id="recon-protocol"
              value={protocolId}
              onChange={(e) => handleProtocolChange(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            >
              <option value="">No protocol (move to Fridge only)</option>
              {sortedProtocols.map((p) => {
                const matchTag =
                  selectedSourceItem && namesMatchCompound(p.name, selectedSourceItem.name)
                    ? ' · Match'
                    : '';
                return (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.doseAmount} {p.doseUnit} · {p.active ? 'Active' : 'Paused'}){matchTag}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Source Lyophilized Vial */}
          <div className="space-y-1.5">
            <label
              htmlFor="recon-source-item"
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
            >
              <Snowflake className="w-3.5 h-3.5 text-sky-500" />
              Pull from Cold Storage
            </label>
            <select
              id="recon-source-item"
              value={sourceItemId}
              onChange={(e) => handleSourceChange(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            >
              <option value="">None / not tracked in Storage</option>
              {availableVials.map((item) => {
                const matchTag =
                  selectedProtocol && namesMatchCompound(item.name, selectedProtocol.name)
                    ? '★ '
                    : '';
                const lotPart = item.batchNumber ? ` · Lot ${item.batchNumber}` : '';
                const expPart = item.expirationDate ? ` · Exp ${item.expirationDate}` : '';
                return (
                  <option key={item.id} value={item.id}>
                    {matchTag}
                    {item.name} ({item.strengthAmount} {item.strengthUnit}, {item.quantity} left)
                    {lotPart}
                    {expPart}
                  </option>
                );
              })}
            </select>

            {sourceExpired && (
              <p className="flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                This lyophilized vial expired {Math.abs(sourceExpDaysLeft!)} day
                {Math.abs(sourceExpDaysLeft!) === 1 ? '' : 's'} ago ({selectedSourceItem?.expirationDate}).
              </p>
            )}
            {!sourceExpired && sourceExpiringSoon && (
              <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Expires in {sourceExpDaysLeft}d ({selectedSourceItem?.expirationDate}) — within the 28-day usage window.
              </p>
            )}
          </div>

          {/* Vial Size, BAC Water, Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="recon-vial-mg"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Vial Size (mg)
              </label>
              <input
                id="recon-vial-mg"
                type="number"
                step="any"
                min="0.01"
                required
                value={vialQuantityMg}
                onChange={(e) => setVialQuantityMg(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="recon-bac-ml"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                BAC Water (mL)
              </label>
              <input
                id="recon-bac-ml"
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
              <label
                htmlFor="recon-date"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Recon Date
              </label>
              <input
                id="recon-date"
                type="date"
                required
                value={reconstitutedDate}
                onChange={(e) => setReconstitutedDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          {/* Quick BAC water chips */}
          <div className="flex flex-wrap items-center gap-1.5 -mt-1">
            <span className="text-[11px] text-slate-400 mr-1">BAC presets:</span>
            {[1, 1.5, 2, 2.5, 3].map((ml) => (
              <button
                key={ml}
                type="button"
                onClick={() => setBacWaterMl(String(ml))}
                className={`px-2 py-0.5 text-[11px] font-mono rounded-md border transition-colors cursor-pointer ${
                  parseFloat(bacWaterMl) === ml
                    ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 font-semibold'
                    : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {ml} mL
              </button>
            ))}
          </div>

          {/* Optional Diluent Reference */}
          {diluentItems.length > 0 && (
            <div className="space-y-1.5">
              <label
                htmlFor="recon-diluent"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Diluent Used (Optional Reference)
              </label>
              <select
                id="recon-diluent"
                value={diluentItemId}
                onChange={(e) => setDiluentItemId(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
              >
                <option value="">Not specified</option>
                {diluentItems.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                    {d.batchNumber ? ` · Lot ${d.batchNumber}` : ''}
                    {d.vendor ? ` (${d.vendor})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Live Concentration & Draw Preview */}
          {calc.valid && (
            <div
              className={`p-3.5 rounded-xl border text-xs space-y-1.5 ${
                calc.exceedsSyringe && selectedProtocol
                  ? 'bg-rose-50/70 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
                  : 'bg-teal-50/70 dark:bg-teal-950/40 border-teal-200/80 dark:border-teal-800/60 text-teal-900 dark:text-teal-100'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Beaker className="w-3.5 h-3.5" />
                  {formatNumber(calc.concentrationMgPerMl, 2)} mg/mL (
                  {formatNumber(calc.concentrationMcgPerMl, 0)} mcg/mL)
                </span>
                {selectedProtocol && (
                  <span className="font-mono font-semibold">
                    {calc.totalDosesPerVial} doses/vial
                  </span>
                )}
              </div>

              {selectedProtocol && (
                <div className="flex flex-wrap items-center gap-1.5 font-mono">
                  <span className="font-sans opacity-80">Draw for {selectedProtocol.doseAmount} {selectedProtocol.doseUnit}:</span>
                  {drawChanged ? (
                    <>
                      <span className="line-through opacity-60">
                        {formatNumber(selectedProtocol.syringeUnits, 1)} IU
                      </span>
                      <ArrowRight className="w-3 h-3" />
                      <span className="font-bold">
                        {formatNumber(calc.syringeUnits, 1)} IU ({formatNumber(calc.volumeToDrawMl, 3)} mL)
                      </span>
                    </>
                  ) : (
                    <span className="font-bold">
                      {formatNumber(calc.syringeUnits, 1)} IU ({formatNumber(calc.volumeToDrawMl, 3)} mL)
                    </span>
                  )}
                </div>
              )}

              {selectedProtocol && calc.exceedsSyringe && (
                <p className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Exceeds {activeSyringeSize.toFixed(1)} mL syringe capacity. Reduce BAC water or adjust syringe size in protocol settings.
                </p>
              )}
            </div>
          )}

          {/* Previous Active Vial Handling */}
          {selectedProtocol && (
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Previous vial ({formatNumber(selectedProtocol.remainingMg, 2)} mg remaining)
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPreviousVialAction('finish')}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    previousVialAction === 'finish'
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Mark old vial finished
                </button>
                <button
                  type="button"
                  onClick={() => setPreviousVialAction('keep')}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    previousVialAction === 'keep'
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Keep old vial in fridge
                </button>
              </div>
              {previousVialAction === 'finish' && (
                <div className="flex items-center gap-2 text-xs">
                  <label htmlFor="recon-prev-reason" className="text-slate-500 dark:text-slate-400">
                    Reason:
                  </label>
                  <select
                    id="recon-prev-reason"
                    value={previousVialEndReason}
                    onChange={(e) => setPreviousVialEndReason(e.target.value as VialEndReason)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200"
                  >
                    <option value="replaced">Replaced with new vial</option>
                    <option value="finished">Finished / empty</option>
                    <option value="expired">Expired (&gt;28 days)</option>
                    <option value="discarded">Discarded</option>
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Notes */}
          <div className="space-y-1.5">
            <label
              htmlFor="recon-notes"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
            >
              Notes (Optional)
            </label>
            <input
              id="recon-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Slow swirl, crystal clear, fresh Hospira BAC"
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
            />
          </div>

          {!selectedProtocol && !selectedSourceItem && (
            <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
              Select a protocol or a storage vial to reconstitute.
            </p>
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
              id="btn-confirm-reconstitute"
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4" />
              Confirm Reconstitution
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
