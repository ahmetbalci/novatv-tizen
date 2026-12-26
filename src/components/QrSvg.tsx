import React, { useMemo } from 'react';
import QRCode from 'qrcode';

export const QrSvg: React.FC<{ value: string; size?: number; label: string }> = ({ value, size = 260, label }) => {
  const { modulesCount, pathData } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    const parts: string[] = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (data[r * count + c]) {
          parts.push(`M${c},${r}h1v1h-1z`);
        }
      }
    }
    return { modulesCount: count, pathData: parts.join('') };
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`-4 -4 ${modulesCount + 8} ${modulesCount + 8}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
      style={{ display: 'block', background: '#ffffff', borderRadius: 16 }}
    >
      <rect x={-4} y={-4} width={modulesCount + 8} height={modulesCount + 8} fill="#ffffff" />
      <path d={pathData} fill="#090a10" />
    </svg>
  );
};
