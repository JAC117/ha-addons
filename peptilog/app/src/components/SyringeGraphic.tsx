import React from 'react';
import type { SyringeSize } from '../types';
import { formatNumber } from '../utils/calculations';

interface SyringeGraphicProps {
  syringeSize: SyringeSize;
  syringeUnits: number;
  maxSyringeUnits: number;
  exceedsSyringe: boolean;
  valid: boolean;
}

export const SyringeGraphic: React.FC<SyringeGraphicProps> = ({
  syringeSize,
  syringeUnits,
  maxSyringeUnits,
  exceedsSyringe,
  valid,
}) => {
  // Barrel coordinate geometry (horizontal clinical syringe).
  // Reserve 16px at the flange end so the 14px stopper stays inside the barrel at 100% fill.
  const barrelX = 110;
  const barrelWidth = 340;
  const scaleWidth = barrelWidth - 16;
  const barrelY = 48;
  const barrelHeight = 64;

  const clampedUnits = valid ? Math.min(maxSyringeUnits, Math.max(0, syringeUnits)) : 0;
  const fillRatio = maxSyringeUnits > 0 ? clampedUnits / maxSyringeUnits : 0;
  const fillWidth = fillRatio * scaleWidth;
  const stopperX = barrelX + fillWidth;

  // Tick mark configuration per syringe size
  const majorStep = syringeSize === 0.3 ? 5 : 10;
  const minorStep = syringeSize === 0.3 ? 1 : syringeSize === 0.5 ? 1 : 2;

  const ticks: Array<{ unit: number; x: number; isMajor: boolean; isMid: boolean }> = [];
  for (let u = 0; u <= maxSyringeUnits; u += minorStep) {
    const x = barrelX + (u / maxSyringeUnits) * scaleWidth;
    const isMajor = u % majorStep === 0;
    const isMid = !isMajor && u % (majorStep / 2) === 0;
    ticks.push({ unit: u, x, isMajor, isMid });
  }

  const liquidColor = exceedsSyringe ? '#ef4444' : '#0d9488';
  const liquidLight = exceedsSyringe ? '#fca5a5' : '#5eead4';

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox="0 0 600 175"
        className="w-full min-w-[440px] h-auto select-none"
        role="img"
        aria-label={`U-100 ${syringeSize} mL insulin syringe filled to ${formatNumber(syringeUnits, 1)} units`}
      >
        <defs>
          <linearGradient id="liquidGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={liquidLight} stopOpacity="0.85" />
            <stop offset="45%" stopColor={liquidColor} stopOpacity="0.82" />
            <stop offset="100%" stopColor={liquidColor} stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id="barrelGlass" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.4" />
            <stop offset="25%" stopColor="#ffffff" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#0f172a" stopOpacity="0.08" />
          </linearGradient>
          <linearGradient id="needleMetal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#cbd5e1" />
            <stop offset="50%" stopColor="#94a3b8" />
            <stop offset="100%" stopColor="#64748b" />
          </linearGradient>
        </defs>

        {/* Needle */}
        <polygon points="18,80 76,78.5 76,81.5" fill="url(#needleMetal)" />
        {/* Needle Hub (Orange U-100 Clinical Standard) */}
        <rect x="76" y="68" width="22" height="24" rx="3" fill="#ea580c" />
        <rect x="98" y="62" width="12" height="36" rx="2" fill="#c2410c" />

        {/* Syringe Barrel Background */}
        <rect
          x={barrelX}
          y={barrelY}
          width={barrelWidth}
          height={barrelHeight}
          rx="4"
          className="fill-slate-100 dark:fill-slate-800/90 stroke-slate-400 dark:stroke-slate-500"
          strokeWidth="1.75"
        />

        {/* Drawn Liquid Fill */}
        {valid && fillWidth > 0 && (
          <rect
            x={barrelX + 1}
            y={barrelY + 1}
            width={Math.max(0, fillWidth - 1)}
            height={barrelHeight - 2}
            rx="2"
            fill="url(#liquidGrad)"
            style={{ transition: 'width 260ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        )}

        {/* Rubber Stopper & Plunger Rod */}
        <g style={{ transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)', transform: `translateX(${fillWidth}px)` }}>
          {/* Black Rubber Stopper (leading edge sits exactly at draw mark) */}
          <rect
            x={barrelX}
            y={barrelY + 2}
            width="14"
            height={barrelHeight - 4}
            rx="2"
            className="fill-slate-800 dark:fill-slate-200"
          />
          <line
            x1={barrelX + 4}
            y1={barrelY + 4}
            x2={barrelX + 4}
            y2={barrelY + barrelHeight - 4}
            className="stroke-slate-600 dark:stroke-slate-400"
            strokeWidth="1.5"
          />
          <line
            x1={barrelX + 10}
            y1={barrelY + 4}
            x2={barrelX + 10}
            y2={barrelY + barrelHeight - 4}
            className="stroke-slate-600 dark:stroke-slate-400"
            strokeWidth="1.5"
          />
          {/* Plunger Rod extending right (clipped cleanly via viewBox) */}
          <rect
            x={barrelX + 14}
            y={barrelY + 25}
            width={Math.max(60, 480 - barrelX - fillWidth)}
            height="14"
            className="fill-slate-300 dark:fill-slate-600 stroke-slate-400 dark:stroke-slate-500"
            strokeWidth="1"
          />
          {/* Plunger Thumb Pad */}
          <rect
            x={Math.min(580, barrelX + 14 + Math.max(60, 480 - barrelX - fillWidth))}
            y={barrelY + 12}
            width="10"
            height="40"
            rx="3"
            className="fill-slate-400 dark:fill-slate-500"
          />
        </g>

        {/* Barrel Finger Flanges */}
        <rect
          x={barrelX + barrelWidth}
          y={barrelY - 14}
          width="10"
          height={barrelHeight + 28}
          rx="3"
          className="fill-slate-200 dark:fill-slate-700 stroke-slate-400 dark:stroke-slate-500"
          strokeWidth="1.5"
        />

        {/* Glass Specular Overlay */}
        <rect
          x={barrelX}
          y={barrelY}
          width={barrelWidth}
          height={barrelHeight}
          rx="4"
          fill="url(#barrelGlass)"
          pointerEvents="none"
        />

        {/* Graduated Tick Marks */}
        {ticks.map((t) => {
          const tickH = t.isMajor ? 18 : t.isMid ? 12 : 7;
          return (
            <g key={t.unit}>
              <line
                x1={t.x}
                y1={barrelY}
                x2={t.x}
                y2={barrelY + tickH}
                className={
                  t.isMajor
                    ? 'stroke-slate-800 dark:stroke-slate-100'
                    : 'stroke-slate-500 dark:stroke-slate-400'
                }
                strokeWidth={t.isMajor ? 1.5 : 0.9}
              />
              {t.isMajor && (
                <text
                  x={t.x}
                  y={barrelY + barrelHeight + 17}
                  textAnchor="middle"
                  className="fill-slate-600 dark:fill-slate-300 font-mono text-[10px] font-medium"
                >
                  {t.unit}
                </text>
              )}
            </g>
          );
        })}

        {/* Unit Scale Caption */}
        <text
          x={barrelX + barrelWidth / 2}
          y={barrelY + barrelHeight + 35}
          textAnchor="middle"
          className="fill-slate-400 dark:fill-slate-500 text-[10px] font-medium tracking-wide uppercase"
        >
          U-100 Insulin Units ({syringeSize.toFixed(1)} mL · {maxSyringeUnits} IU Max)
        </text>

        {/* Active Draw Callout Indicator */}
        {valid && syringeUnits > 0 && (
          <g
            style={{
              transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
              transform: `translateX(${Math.min(barrelX + barrelWidth, Math.max(barrelX, stopperX))}px)`,
            }}
          >
            <line
              x1="0"
              y1={barrelY - 6}
              x2="0"
              y2={barrelY + barrelHeight + 2}
              stroke={exceedsSyringe ? '#ef4444' : '#0d9488'}
              strokeWidth="2"
              strokeDasharray="3 2"
            />
            <polygon
              points="0,42 -5,34 5,34"
              fill={exceedsSyringe ? '#ef4444' : '#0d9488'}
            />
            <rect
              x="-42"
              y="8"
              width="84"
              height="24"
              rx="6"
              fill={exceedsSyringe ? '#ef4444' : '#0d9488'}
            />
            <text
              x="0"
              y="24"
              textAnchor="middle"
              className="fill-white font-mono text-[11px] font-semibold"
            >
              {formatNumber(syringeUnits, 1)} IU
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
