import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, Clock, SkipForward, X } from 'lucide-react';
import type { DoseAdjustment, Protocol } from '../types';
import {
  formatRelativeDayTime,
  formatScheduledDayLabel,
  toLocalDateKey,
} from '../utils/schedule';
import { parseDatetimeLocal } from '../utils/validation';

export interface SkipDoseTarget {
  protocol: Protocol;
  slotIndex: number;
  slotLabel: string;
  scheduledDateKey: string;
  adjustment?: DoseAdjustment;
}

interface SkipDoseModalProps {
  target: SkipDoseTarget | null;
  onClose: () => void;
  onDefer: (target: SkipDoseTarget, deferredUntil: string) => void;
  onSkip: (target: SkipDoseTarget, reason?: string) => void;
}

type Step = 'choose' | 'defer' | 'skip';

const MAX_DEFER_DAYS = 7;
const SKIP_REASONS = ['Feeling unwell', 'Traveling', 'Out of supply', 'Planned break'];

interface DeferPreset {
  id: string;
  label: string;
  at: Date;
}

function toDatetimeLocalValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildDeferPresets(now: Date): DeferPreset[] {
  const presets: DeferPreset[] = [
    { id: '1h', label: 'In 1 hour', at: new Date(now.getTime() + 60 * 60 * 1000) },
    { id: '3h', label: 'In 3 hours', at: new Date(now.getTime() + 3 * 60 * 60 * 1000) },
  ];
  const evening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0);
  if (evening.getTime() - now.getTime() >= 60 * 60 * 1000) {
    presets.push({ id: 'evening', label: 'This evening', at: evening });
  }
  presets.push({
    id: 'tomorrow',
    label: 'Tomorrow',
    at: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0),
  });
  return presets;
}

/**
 * Asks whether to defer a scheduled dose to a later time or skip it. Mounted only while
 * open so its choices reset each time it is opened.
 */
export const SkipDoseModal: React.FC<SkipDoseModalProps> = ({ target, ...rest }) => {
  if (!target) return null;
  return (
    <SkipDoseDialog
      key={`${target.protocol.id}|${target.scheduledDateKey}|${target.slotIndex}`}
      target={target}
      {...rest}
    />
  );
};

const SkipDoseDialog: React.FC<Omit<SkipDoseModalProps, 'target'> & { target: SkipDoseTarget }> = ({
  target,
  onClose,
  onDefer,
  onSkip,
}) => {
  const [now, setNow] = useState(() => new Date());
  const presets = useMemo(() => buildDeferPresets(now), [now]);
  const [step, setStep] = useState<Step>('choose');
  const [deferChoice, setDeferChoice] = useState<string>(presets[0].id);
  const [customValue, setCustomValue] = useState<string>(() =>
    toDatetimeLocalValue(presets[0].at)
  );
  const [reason, setReason] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const { protocol, slotLabel, scheduledDateKey, adjustment } = target;
  const todayKey = toLocalDateKey(now);
  const isCarriedOver = scheduledDateKey !== todayKey;
  const scheduledDayLabel = formatScheduledDayLabel(scheduledDateKey, todayKey);
  const scheduledForLabel =
    scheduledDayLabel === 'Today' || scheduledDayLabel === 'Yesterday'
      ? scheduledDayLabel.toLowerCase()
      : scheduledDayLabel;
  const maxDeferAt = new Date(now.getTime() + MAX_DEFER_DAYS * 24 * 60 * 60 * 1000);

  const deferAt: Date | null = useMemo(() => {
    if (deferChoice !== 'custom') {
      return presets.find((p) => p.id === deferChoice)?.at ?? null;
    }
    return parseDatetimeLocal(customValue);
  }, [deferChoice, customValue, presets]);

  const deferError =
    deferAt === null
      ? 'Choose a date and time.'
      : deferAt.getTime() <= now.getTime()
        ? 'Choose a time in the future.'
        : deferAt.getTime() > maxDeferAt.getTime()
          ? `Doses can be deferred up to ${MAX_DEFER_DAYS} days ahead.`
          : null;

  const handleConfirmDefer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deferAt || deferError) return;
    const currentNow = new Date();
    if (deferAt.getTime() <= currentNow.getTime()) {
      setNow(currentNow);
      return;
    }
    onDefer(target, deferAt.toISOString());
    onClose();
  };

  const handleConfirmSkip = (e: React.FormEvent) => {
    e.preventDefault();
    onSkip(target, reason.trim() || undefined);
    onClose();
  };

  const optionClass = (selected: boolean) =>
    `w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left text-sm transition-colors cursor-pointer ${
      selected
        ? 'border-teal-500 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-100'
        : 'border-slate-200 dark:border-slate-700 hover:border-teal-400 text-slate-700 dark:text-slate-200'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="skip-dose-title"
        className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: protocol.color }} />
            <div className="min-w-0">
              <h2
                id="skip-dose-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
              >
                Skip or defer {protocol.name}?
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {slotLabel}
                {isCarriedOver && ` · scheduled ${scheduledForLabel}`}
                {adjustment?.kind === 'deferred' && adjustment.deferredUntil &&
                  ` · deferred to ${formatRelativeDayTime(new Date(adjustment.deferredUntil), now)}`}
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

        {step === 'choose' && (
          <div className="p-6 space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Would you like to take this dose later, or skip it?
            </p>
            <button
              type="button"
              id="btn-choose-defer"
              autoFocus
              onClick={() => setStep('defer')}
              className="w-full flex items-start gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 hover:bg-teal-50/50 dark:hover:bg-teal-950/30 text-left transition-colors cursor-pointer"
            >
              <span className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 flex items-center justify-center shrink-0">
                <Clock className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Defer dose
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Take it later. It moves to the time you choose and stays on your checklist.
                </span>
              </span>
            </button>
            <button
              type="button"
              id="btn-choose-skip"
              onClick={() => setStep('skip')}
              className="w-full flex items-start gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-amber-500 hover:bg-amber-50/50 dark:hover:bg-amber-950/30 text-left transition-colors cursor-pointer"
            >
              <span className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 flex items-center justify-center shrink-0">
                <SkipForward className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Skip dose
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  You won&apos;t take it. Nothing is deducted from the vial and it doesn&apos;t count
                  against your adherence.
                </span>
              </span>
            </button>
          </div>
        )}

        {step === 'defer' && (
          <form onSubmit={handleConfirmDefer} className="p-6 space-y-4">
            <button
              type="button"
              onClick={() => setStep('choose')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>

            <fieldset className="space-y-2">
              <legend className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Defer until
              </legend>
              {presets.map((preset) => (
                <label key={preset.id} className={optionClass(deferChoice === preset.id)}>
                  <span className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="defer-choice"
                      value={preset.id}
                      checked={deferChoice === preset.id}
                      onChange={() => setDeferChoice(preset.id)}
                      className="accent-teal-600"
                    />
                    <span className="font-medium">{preset.label}</span>
                  </span>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    {formatRelativeDayTime(preset.at, now)}
                  </span>
                </label>
              ))}
              <label className={optionClass(deferChoice === 'custom')}>
                <span className="flex items-center gap-2.5">
                  <input
                    type="radio"
                    name="defer-choice"
                    value="custom"
                    checked={deferChoice === 'custom'}
                    onChange={() => setDeferChoice('custom')}
                    className="accent-teal-600"
                  />
                  <span className="font-medium">Pick a time</span>
                </span>
                <CalendarClock className="w-4 h-4 text-slate-400" />
              </label>
              {deferChoice === 'custom' && (
                <input
                  id="defer-custom-time"
                  type="datetime-local"
                  aria-label="Custom defer time"
                  value={customValue}
                  min={toDatetimeLocalValue(now)}
                  max={toDatetimeLocalValue(maxDeferAt)}
                  onChange={(e) => setCustomValue(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                />
              )}
            </fieldset>

            {deferError ? (
              <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                {deferError}
              </p>
            ) : (
              deferAt &&
              toLocalDateKey(deferAt) !== todayKey && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  This dose will move to that day&apos;s checklist. When you log it, it still counts
                  as the dose scheduled for {scheduledForLabel}.
                </p>
              )
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={Boolean(deferError)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold cursor-pointer"
              >
                <Clock className="w-4 h-4" /> Defer Dose
              </button>
            </div>
          </form>
        )}

        {step === 'skip' && (
          <form onSubmit={handleConfirmSkip} className="p-6 space-y-4">
            <button
              type="button"
              onClick={() => setStep('choose')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>

            <div className="space-y-2">
              <label
                htmlFor="skip-reason"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Reason (optional)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {SKIP_REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    aria-pressed={reason === r}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      reason === r
                        ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-400'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <input
                id="skip-reason"
                type="text"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Add a note..."
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              Skipped doses aren&apos;t deducted from the vial and don&apos;t count against your adherence or
              streak. You can undo this from the checklist.
            </p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold cursor-pointer"
              >
                <SkipForward className="w-4 h-4" /> Skip Dose
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
