import type { MassUnit, Protocol, SyringeSize } from '../types';

export interface ReconstitutionInput {
  vialQuantity: number;
  vialUnit: MassUnit;
  bacWaterMl: number;
  desiredDose: number;
  doseUnit: MassUnit;
  syringeSize: SyringeSize;
}

export interface ReconstitutionResult {
  valid: boolean;
  vialMg: number;
  vialMcg: number;
  doseMg: number;
  doseMcg: number;
  concentrationMgPerMl: number;
  concentrationMcgPerMl: number;
  volumeToDrawMl: number;
  syringeUnits: number;
  maxSyringeUnits: number;
  totalDosesPerVial: number;
  exceedsSyringe: boolean;
  fillPercent: number;
}

export function toMg(amount: number, unit: MassUnit): number {
  return unit === 'mg' ? amount : amount / 1000;
}

export function toMcg(amount: number, unit: MassUnit): number {
  return unit === 'mcg' ? amount : amount * 1000;
}

export function calculateReconstitution(input: ReconstitutionInput): ReconstitutionResult {
  const maxSyringeUnits = Math.round(input.syringeSize * 100);
  const vialMg = toMg(Math.max(0, input.vialQuantity), input.vialUnit);
  const vialMcg = vialMg * 1000;
  const doseMg = toMg(Math.max(0, input.desiredDose), input.doseUnit);
  const doseMcg = doseMg * 1000;
  const bacWaterMl = Math.max(0, input.bacWaterMl);

  if (vialMg <= 0 || bacWaterMl <= 0 || doseMg <= 0) {
    return {
      valid: false,
      vialMg,
      vialMcg,
      doseMg,
      doseMcg,
      concentrationMgPerMl: 0,
      concentrationMcgPerMl: 0,
      volumeToDrawMl: 0,
      syringeUnits: 0,
      maxSyringeUnits,
      totalDosesPerVial: 0,
      exceedsSyringe: false,
      fillPercent: 0,
    };
  }

  const concentrationMgPerMl = vialMg / bacWaterMl;
  const concentrationMcgPerMl = vialMcg / bacWaterMl;
  const volumeToDrawMl = doseMg / concentrationMgPerMl;
  // Standard U-100 insulin syringe: 1.0 mL = 100 units (IU)
  const syringeUnits = volumeToDrawMl * 100;
  const totalDosesPerVial = Math.floor(vialMcg / doseMcg);
  const exceedsSyringe = volumeToDrawMl > input.syringeSize + 1e-6;
  const fillPercent = Math.min(100, Math.max(0, (syringeUnits / maxSyringeUnits) * 100));

  return {
    valid: true,
    vialMg,
    vialMcg,
    doseMg,
    doseMcg,
    concentrationMgPerMl,
    concentrationMcgPerMl,
    volumeToDrawMl,
    syringeUnits,
    maxSyringeUnits,
    totalDosesPerVial,
    exceedsSyringe,
    fillPercent,
  };
}

/**
 * The protocol with its draw (units and volume) worked out from its own dose, vial size and BAC
 * water. Use it whenever those may have come from different edits, so they can't disagree.
 */
export function withComputedDraw(protocol: Protocol): Protocol {
  const calc = calculateReconstitution({
    vialQuantity: protocol.vialQuantityMg,
    vialUnit: 'mg',
    bacWaterMl: protocol.bacWaterMl,
    desiredDose: protocol.doseAmount,
    doseUnit: protocol.doseUnit,
    syringeSize: protocol.syringeSize,
  });
  if (!calc.valid) return protocol;
  return {
    ...protocol,
    syringeUnits: Number(calc.syringeUnits.toFixed(2)),
    volumeMl: Number(calc.volumeToDrawMl.toFixed(4)),
  };
}

export function formatNumber(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  return Number(val.toFixed(maxDecimals)).toLocaleString('en-US', {
    maximumFractionDigits: maxDecimals,
  });
}
