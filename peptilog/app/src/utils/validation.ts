import type { FrequencyType, MassUnit } from '../types';
import { toMg } from './calculations';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value: string): boolean {
  if (!DATE_KEY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

export interface ProtocolFormValues {
  name: string;
  doseAmount: string;
  doseUnit: MassUnit;
  vialQuantityMg: string;
  bacWaterMl: string;
  frequencyType: FrequencyType;
  specificDays: number[];
  startDate: string;
  reconstitutedDate: string;
}

/** Problems that stop a protocol from being saved, in form order (empty when it can be saved). */
export function validateProtocolForm(values: ProtocolFormValues): string[] {
  const errors: string[] = [];
  const dose = parseFloat(values.doseAmount);
  const vialMg = parseFloat(values.vialQuantityMg);
  const bacMl = parseFloat(values.bacWaterMl);

  if (!values.name.trim()) errors.push('Enter a peptide or compound name.');
  if (!(vialMg > 0)) errors.push('Enter the vial amount (above 0 mg).');
  if (!(bacMl > 0)) errors.push('Enter the BAC water volume (above 0 mL).');
  if (!(dose > 0)) {
    errors.push('Enter a dose above zero.');
  } else if (vialMg > 0 && toMg(dose, values.doseUnit) > vialMg) {
    errors.push('The dose is larger than the whole vial.');
  }
  if (values.frequencyType === 'specific_days' && values.specificDays.length === 0) {
    errors.push('Pick at least one day of the week.');
  }
  if (!isValidDateKey(values.startDate)) errors.push('Choose a start date.');
  if (!isValidDateKey(values.reconstitutedDate)) errors.push('Choose the date the vial was reconstituted.');
  return errors;
}

const DATETIME_LOCAL_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

/**
 * Parses a datetime-local value; returns null when it is empty, syntactically invalid,
 * rolls over across calendar dates (e.g. Feb 30), or exceeds representable years.
 */
export function parseDatetimeLocal(value: string): Date | null {
  if (!value) return null;
  const match = DATETIME_LOCAL_RE.exec(value);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const day = Number(match[3]);
  const h = Number(match[4]);
  const min = Number(match[5]);
  const sec = match[6] ? Number(match[6]) : 0;
  const ms = match[7] ? Number(match[7].padEnd(3, '0')) : 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  const d = new Date(y, m - 1, day, h, min, sec, ms);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== y ||
    d.getMonth() !== m - 1 ||
    d.getDate() !== day ||
    d.getHours() !== h ||
    d.getMinutes() !== min ||
    d.getSeconds() !== sec
  ) {
    return null;
  }
  return d;
}
