import React from 'react';

const chains = [['wrist', 'elbow', 'shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ankle']];
const colors = { left: '#44e2d3', right: '#ffb648' };

export function PoseOverlay({ sides, width, height, labelSide }) {
  if (!width || !height || !sides) return null;
  const radius = Math.max(2.4, Math.min(width, height) / 135);
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    >
      {['left', 'right'].map((side) => {
        const points = sides[side]?.points || sides[side] || {};
        return (
          <g key={side} fill={colors[side]} strokeLinecap="round" strokeLinejoin="round">
            {chains.flatMap((chain) =>
              chain.slice(1).map((name, i) => {
                const a = points[chain[i]],
                  b = points[name];
                if (!a || !b) return null;
                const ends = { x1: a.x * width, y1: a.y * height, x2: b.x * width, y2: b.y * height };
                return (
                  <g key={chain[i] + '-' + name}>
                    <line {...ends} stroke="#10252e" strokeWidth={1.45 * radius} />
                    <line {...ends} stroke={colors[side]} strokeWidth={0.82 * radius} />
                  </g>
                );
              }),
            )}
            {Object.entries(points).map(
              ([key, p]) =>
                p && (
                  <g key={key}>
                    <circle
                      cx={p.x * width}
                      cy={p.y * height}
                      r={radius}
                      stroke="#132c37"
                      strokeWidth={0.4 * radius}
                    />
                    {side === labelSide && ['hip', 'knee', 'ankle'].includes(key) && (
                      <text
                        x={p.x * width + radius * 2}
                        y={p.y * height - radius}
                        fontSize={radius * 2.9}
                        fontWeight="700"
                        fill="white"
                        stroke="#16313b"
                        strokeWidth={radius * 0.7}
                        paintOrder="stroke"
                      >
                        {{ hip: 'A', knee: 'B', ankle: 'C' }[key]}
                      </text>
                    )}
                  </g>
                ),
            )}
          </g>
        );
      })}
    </svg>
  );
}
