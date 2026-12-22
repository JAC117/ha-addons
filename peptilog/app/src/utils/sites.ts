import type { DoseLog, InjectionZoneId, Route, ZoneStatus } from '../types';

export interface InjectionZoneMeta {
  id: InjectionZoneId;
  label: string;
  shortLabel: string;
  region: 'Abdomen' | 'Thighs' | 'Glutes' | 'Deltoids';
  view: 'front' | 'back' | 'both';
  routes: Route[];
}

export const INJECTION_ZONES: InjectionZoneMeta[] = [
  // Abdomen (4 quadrants)
  { id: 'abd-lu', label: 'Left Upper Abdomen', shortLabel: 'Abd LU', region: 'Abdomen', view: 'front', routes: ['SubQ'] },
  { id: 'abd-ru', label: 'Right Upper Abdomen', shortLabel: 'Abd RU', region: 'Abdomen', view: 'front', routes: ['SubQ'] },
  { id: 'abd-ll', label: 'Left Lower Abdomen', shortLabel: 'Abd LL', region: 'Abdomen', view: 'front', routes: ['SubQ'] },
  { id: 'abd-rl', label: 'Right Lower Abdomen', shortLabel: 'Abd RL', region: 'Abdomen', view: 'front', routes: ['SubQ'] },
  // Left Thigh (4 locations)
  { id: 'thigh-l-uo', label: 'Left Thigh (Upper Outer)', shortLabel: 'L Thigh UO', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-l-ui', label: 'Left Thigh (Upper Inner)', shortLabel: 'L Thigh UI', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-l-lo', label: 'Left Thigh (Lower Outer)', shortLabel: 'L Thigh LO', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-l-li', label: 'Left Thigh (Lower Inner)', shortLabel: 'L Thigh LI', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  // Right Thigh (4 locations)
  { id: 'thigh-r-uo', label: 'Right Thigh (Upper Outer)', shortLabel: 'R Thigh UO', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-r-ui', label: 'Right Thigh (Upper Inner)', shortLabel: 'R Thigh UI', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-r-lo', label: 'Right Thigh (Lower Outer)', shortLabel: 'R Thigh LO', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  { id: 'thigh-r-li', label: 'Right Thigh (Lower Inner)', shortLabel: 'R Thigh LI', region: 'Thighs', view: 'front', routes: ['SubQ', 'IM'] },
  // Glutes
  { id: 'glute-l', label: 'Left Upper Outer Glute', shortLabel: 'L Glute', region: 'Glutes', view: 'back', routes: ['SubQ', 'IM'] },
  { id: 'glute-r', label: 'Right Upper Outer Glute', shortLabel: 'R Glute', region: 'Glutes', view: 'back', routes: ['SubQ', 'IM'] },
  // Deltoids
  { id: 'delt-l', label: 'Left Deltoid', shortLabel: 'L Delt', region: 'Deltoids', view: 'both', routes: ['SubQ', 'IM'] },
  { id: 'delt-r', label: 'Right Deltoid', shortLabel: 'R Delt', region: 'Deltoids', view: 'both', routes: ['SubQ', 'IM'] },
];

export const ZONE_MAP: Record<InjectionZoneId, InjectionZoneMeta> = INJECTION_ZONES.reduce(
  (acc, z) => {
    acc[z.id] = z;
    return acc;
  },
  {} as Record<InjectionZoneId, InjectionZoneMeta>
);

const LEGACY_ZONE_MAP: Record<string, InjectionZoneId> = {
  'abd-lu-outer': 'abd-lu',
  'abd-lu-inner': 'abd-lu',
  'abd-ru-outer': 'abd-ru',
  'abd-ru-inner': 'abd-ru',
  'abd-ll-outer': 'abd-ll',
  'abd-ll-inner': 'abd-ll',
  'abd-rl-outer': 'abd-rl',
  'abd-rl-inner': 'abd-rl',
  'thigh-l': 'thigh-l-uo',
  'thigh-r': 'thigh-r-uo',
};

export function normalizeZoneId(id: string): InjectionZoneId {
  if (id in ZONE_MAP) return id as InjectionZoneId;
  if (id in LEGACY_ZONE_MAP) return LEGACY_ZONE_MAP[id];
  const gridMatch = /^thigh-(l|r)-r([1-4])c([1-4])$/.exec(id);
  if (gridMatch) {
    const [, side, rowStr, colStr] = gridMatch;
    const isUpper = Number(rowStr) <= 2;
    const isOuter = side === 'r' ? Number(colStr) <= 2 : Number(colStr) >= 3;
    const quad = `${isUpper ? 'u' : 'l'}${isOuter ? 'o' : 'i'}`;
    return `thigh-${side}-${quad}` as InjectionZoneId;
  }
  return 'abd-lu';
}

export interface ZoneState {
  meta: InjectionZoneMeta;
  lastUsed: Date | null;
  hoursSince: number | null;
  daysSince: number | null;
  useCount: number;
  status: ZoneStatus;
  disabled: boolean;
}

export function computeZoneStates(
  logs: DoseLog[],
  disabledSites: InjectionZoneId[],
  now: Date = new Date()
): Record<InjectionZoneId, ZoneState> {
  const lastUsedMap = new Map<InjectionZoneId, Date>();
  const countMap = new Map<InjectionZoneId, number>();

  for (const log of logs) {
    const normalizedId = normalizeZoneId(log.siteId);
    const dt = new Date(log.timestamp);
    countMap.set(normalizedId, (countMap.get(normalizedId) ?? 0) + 1);
    const existing = lastUsedMap.get(normalizedId);
    if (!existing || dt.getTime() > existing.getTime()) {
      lastUsedMap.set(normalizedId, dt);
    }
  }

  const disabledSet = new Set(disabledSites.map((s) => normalizeZoneId(s)));
  const result = {} as Record<InjectionZoneId, ZoneState>;

  for (const meta of INJECTION_ZONES) {
    const disabled = disabledSet.has(meta.id);
    const lastUsed = lastUsedMap.get(meta.id) ?? null;
    const useCount = countMap.get(meta.id) ?? 0;

    let hoursSince: number | null = null;
    let daysSince: number | null = null;
    let status: ZoneStatus = 'ready';

    if (disabled) {
      status = 'disabled';
    } else if (lastUsed) {
      hoursSince = Math.max(0, (now.getTime() - lastUsed.getTime()) / (1000 * 60 * 60));
      daysSince = hoursSince / 24;
      if (hoursSince < 72) {
        status = 'avoid';
      } else if (daysSince <= 7) {
        status = 'recent';
      } else {
        status = 'ready';
      }
    }

    result[meta.id] = {
      meta,
      lastUsed,
      hoursSince,
      daysSince,
      useCount,
      status,
      disabled,
    };
  }

  return result;
}

/** Whether a zone suits every given route (e.g. a mixed SubQ + IM batch at one site). */
export function zoneSupportsRoutes(zoneId: InjectionZoneId, routes: Route[]): boolean {
  const meta = ZONE_MAP[zoneId];
  return Boolean(meta) && routes.every((r) => meta.routes.includes(r));
}

/**
 * Least recently used enabled zone. With `route` (one or several), prefers zones that suit
 * every route, falling back to any enabled zone when none do.
 */
export function getRecommendedSite(
  logs: DoseLog[],
  disabledSites: InjectionZoneId[],
  route?: Route | Route[],
  now: Date = new Date()
): ZoneState | null {
  const states = Object.values(computeZoneStates(logs, disabledSites, now));
  const enabled = states.filter((s) => !s.disabled);
  if (enabled.length === 0) return null;

  const routes = route === undefined ? [] : Array.isArray(route) ? route : [route];
  const routeFiltered = enabled.filter((s) => zoneSupportsRoutes(s.meta.id, routes));
  const pool = routeFiltered.length > 0 ? routeFiltered : enabled;

  const sorted = [...pool].sort((a, b) => {
    if (!a.lastUsed && !b.lastUsed) return 0;
    if (!a.lastUsed) return -1;
    if (!b.lastUsed) return 1;
    return a.lastUsed.getTime() - b.lastUsed.getTime();
  });

  return sorted[0] ?? null;
}

export function formatRelativeRecency(state: ZoneState): string {
  if (state.disabled) return 'Disabled';
  if (!state.lastUsed || state.hoursSince === null) return 'Never used';
  if (state.hoursSince < 1) return 'Just now';
  if (state.hoursSince < 24) return `${Math.floor(state.hoursSince)}h ago`;
  const days = Math.floor(state.hoursSince / 24);
  if (days === 1) return '1 day ago';
  return `${days} days ago`;
}
