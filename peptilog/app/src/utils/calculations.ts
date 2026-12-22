import type { MassUnit, SyringeSize } from '../types';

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

export function formatNumber(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  return Number(val.toFixed(maxDecimals)).toLocaleString('en-US', {
    maximumFractionDigits: maxDecimals,
  });
}
