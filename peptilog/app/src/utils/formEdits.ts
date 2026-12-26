import type { Protocol } from '../types';
import { withComputedDraw } from './calculations';
import { sameData } from './equality';

/**
 * Applies only the fields the user changed in an edit form. `opened` is the record the form was
 * filled from and `current` the record now: anything that changed in between (such as a dose
 * synced from another device) is kept unless the user edited that same field.
 */
export function applyFormEdits<T extends object>(opened: T, submitted: Partial<T>, current: T): T {
  const result = { ...current };
  for (const key of Object.keys(submitted) as Array<keyof T>) {
    if (sameData(submitted[key], opened[key])) continue;
    if (submitted[key] === undefined) {
      delete result[key];
    } else {
      result[key] = submitted[key] as T[keyof T];
    }
  }
  return result;
}

/** Applies a protocol form's edits (see applyFormEdits) and works out the draw for the result. */
export function applyProtocolEdits(
  opened: Protocol,
  submitted: Partial<Protocol>,
  current: Protocol
): Protocol {
  const edited = applyFormEdits(opened, submitted, current);
  if (opened.activeVialId !== current.activeVialId) {
    // Another device started a new vial while the form was open: vial corrections typed here
    // were about the old vial, so the new vial's own values stand
    edited.vialQuantityMg = current.vialQuantityMg;
    edited.remainingMg = current.remainingMg;
    edited.bacWaterMl = current.bacWaterMl;
    edited.reconstitutedDate = current.reconstitutedDate;
  }
  edited.remainingMg = Math.min(Math.max(0, edited.remainingMg), edited.vialQuantityMg);
  return withComputedDraw(edited);
}
