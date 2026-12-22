import React from 'react';
import type { InjectionZoneId, ZoneStatus } from '../types';
import type { ZoneState } from '../utils/sites';

export const STATUS_COLORS: Record<
  ZoneStatus,
  { fill: string; stroke: string; badge: string; label: string }
> = {
  ready: {
    fill: '#10b981',
    stroke: '#059669',
    badge:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    label: 'Ready (>7 days)',
  },
  recent: {
    fill: '#f59e0b',
    stroke: '#d97706',
    badge:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    label: 'Recent (3–7 days)',
  },
  avoid: {
    fill: '#ef4444',
    stroke: '#dc2626',
    badge:
      'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    label: 'Avoid (<72 hrs)',
  },
  disabled: {
    fill: '#94a3b8',
    stroke: '#64748b',
    badge:
      'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700',
    label: 'Disabled',
  },
};

interface AnatomicalSvgProps {
  viewSide: 'front' | 'back';
  zoneStates: Record<InjectionZoneId, ZoneState>;
  selectedZoneId: InjectionZoneId;
  recommendedZoneId?: InjectionZoneId | null;
  onSelectZone: (zoneId: InjectionZoneId) => void;
  className?: string;
}

export const AnatomicalSvg: React.FC<AnatomicalSvgProps> = ({
  viewSide,
  zoneStates,
  selectedZoneId,
  recommendedZoneId,
  onSelectZone,
  className = 'w-full max-w-[300px] h-auto select-none',
}) => {
  const getZoneFillOpacity = (id: InjectionZoneId) => {
    if (selectedZoneId === id) return 0.92;
    if (zoneStates[id]?.disabled) return 0.28;
    return 0.65;
  };

  const renderZoneProps = (id: InjectionZoneId) => {
    const st = zoneStates[id];
    const colors = STATUS_COLORS[st?.status ?? 'ready'];
    const isRecommended = recommendedZoneId === id;
    const isSelected = selectedZoneId === id;
    return {
      role: 'button' as const,
      tabIndex: 0,
      'aria-label': st ? `${st.meta.label} (${colors.label})` : id,
      'aria-pressed': isSelected,
      fill: colors.fill,
      fillOpacity: getZoneFillOpacity(id),
      stroke: isSelected ? '#0f172a' : isRecommended ? '#0d9488' : colors.stroke,
      strokeWidth: isSelected ? 2.5 : isRecommended ? 2.2 : 1.25,
      className:
        'cursor-pointer transition-all duration-150 hover:opacity-95 focus:outline-none focus-visible:stroke-slate-900 dark:focus-visible:stroke-white',
      onClick: () => onSelectZone(id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectZone(id);
        }
      },
    };
  };

  return (
    <svg
      viewBox="0 0 320 470"
      className={className}
      role="img"
      aria-label={`Anatomical ${viewSide} view injection site map`}
    >
      {/* Clean Clinical Silhouette */}
      <g
        className="fill-slate-100 dark:fill-slate-800/80 stroke-slate-300 dark:stroke-slate-600"
        strokeWidth="1.5"
      >
        <circle cx="160" cy="42" r="24" />
        <path d="M148,64 L148,80 L172,80 L172,64 Z" />
        <path d="M148,80 L110,88 C94,92 84,104 80,124 L64,225 C62,235 72,240 80,235 L98,150 L105,155 L108,245 L100,300 L106,445 C107,454 126,454 128,445 L148,320 L160,305 L172,320 L192,445 C194,454 213,454 214,445 L220,300 L212,245 L215,155 L222,150 L240,235 C248,240 258,235 256,225 L240,124 C236,104 226,92 210,88 L172,80 Z" />
      </g>

      {viewSide === 'front' ? (
        <>
          <circle cx="160" cy="212" r="3" className="fill-slate-400 dark:fill-slate-500" />
          <text
            x="160"
            y="162"
            textAnchor="middle"
            className="fill-slate-400 dark:fill-slate-500 text-[8px] font-semibold uppercase tracking-widest"
          >
            Abdomen (4 Zones)
          </text>

          {/* Deltoids (mirrored: viewer's left = Left, viewer's right = Right) */}
          <ellipse cx="92" cy="118" rx="14" ry="20" {...renderZoneProps('delt-l')}>
            <title>Left Deltoid</title>
          </ellipse>
          <ellipse cx="228" cy="118" rx="14" ry="20" {...renderZoneProps('delt-r')}>
            <title>Right Deltoid</title>
          </ellipse>

          {/* Abdomen 4 Quadrants (mirrored: viewer's left = Left, viewer's right = Right) */}
          <rect x="118" y="172" width="38" height="34" rx="5" {...renderZoneProps('abd-lu')}>
            <title>Left Upper Abdomen</title>
          </rect>
          <rect x="164" y="172" width="38" height="34" rx="5" {...renderZoneProps('abd-ru')}>
            <title>Right Upper Abdomen</title>
          </rect>
          <rect x="118" y="218" width="38" height="34" rx="5" {...renderZoneProps('abd-ll')}>
            <title>Left Lower Abdomen</title>
          </rect>
          <rect x="164" y="218" width="38" height="34" rx="5" {...renderZoneProps('abd-rl')}>
            <title>Right Lower Abdomen</title>
          </rect>

          {/* Thighs (4 locations per leg: 2x2 grid each, mirrored) */}
          <text
            x="160"
            y="282"
            textAnchor="middle"
            className="fill-slate-400 dark:fill-slate-500 text-[8px] font-semibold uppercase tracking-widest"
          >
            Thighs (4 / Leg)
          </text>

          {/* Left Thigh (viewer's left: outer = left col, inner = right col) */}
          <rect x="104" y="290" width="19" height="38" rx="4" {...renderZoneProps('thigh-l-uo')}>
            <title>Left Thigh (Upper Outer)</title>
          </rect>
          <rect x="126" y="290" width="19" height="38" rx="4" {...renderZoneProps('thigh-l-ui')}>
            <title>Left Thigh (Upper Inner)</title>
          </rect>
          <rect x="104" y="332" width="19" height="38" rx="4" {...renderZoneProps('thigh-l-lo')}>
            <title>Left Thigh (Lower Outer)</title>
          </rect>
          <rect x="126" y="332" width="19" height="38" rx="4" {...renderZoneProps('thigh-l-li')}>
            <title>Left Thigh (Lower Inner)</title>
          </rect>

          {/* Right Thigh (viewer's right: inner = left col, outer = right col) */}
          <rect x="175" y="290" width="19" height="38" rx="4" {...renderZoneProps('thigh-r-ui')}>
            <title>Right Thigh (Upper Inner)</title>
          </rect>
          <rect x="197" y="290" width="19" height="38" rx="4" {...renderZoneProps('thigh-r-uo')}>
            <title>Right Thigh (Upper Outer)</title>
          </rect>
          <rect x="175" y="332" width="19" height="38" rx="4" {...renderZoneProps('thigh-r-li')}>
            <title>Right Thigh (Lower Inner)</title>
          </rect>
          <rect x="197" y="332" width="19" height="38" rx="4" {...renderZoneProps('thigh-r-lo')}>
            <title>Right Thigh (Lower Outer)</title>
          </rect>

          <text x="58" y="340" textAnchor="middle" className="fill-slate-400 text-[9px] font-semibold">
            L
          </text>
          <text x="262" y="340" textAnchor="middle" className="fill-slate-400 text-[9px] font-semibold">
            R
          </text>
        </>
      ) : (
        <>
          <line
            x1="160"
            y1="88"
            x2="160"
            y2="250"
            className="stroke-slate-300 dark:stroke-slate-600"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          {/* Back Deltoids */}
          <ellipse cx="92" cy="118" rx="14" ry="20" {...renderZoneProps('delt-l')}>
            <title>Left Deltoid</title>
          </ellipse>
          <ellipse cx="228" cy="118" rx="14" ry="20" {...renderZoneProps('delt-r')}>
            <title>Right Deltoid</title>
          </ellipse>

          {/* Upper Outer Glutes */}
          <text
            x="160"
            y="246"
            textAnchor="middle"
            className="fill-slate-400 dark:fill-slate-500 text-[8px] font-semibold uppercase tracking-widest"
          >
            Upper Outer Glutes
          </text>
          <path
            d="M108,256 C104,274 105,294 112,304 L146,298 L146,258 Z"
            {...renderZoneProps('glute-l')}
          >
            <title>Left Upper Outer Glute</title>
          </path>
          <path
            d="M212,256 C216,274 215,294 208,304 L174,298 L174,258 Z"
            {...renderZoneProps('glute-r')}
          >
            <title>Right Upper Outer Glute</title>
          </path>

          <text x="58" y="285" textAnchor="middle" className="fill-slate-400 text-[9px] font-semibold">
            L
          </text>
          <text x="262" y="285" textAnchor="middle" className="fill-slate-400 text-[9px] font-semibold">
            R
          </text>
        </>
      )}
    </svg>
  );
};
