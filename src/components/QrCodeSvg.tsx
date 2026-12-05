import { useMemo } from 'react';
import QRCode from 'qrcode';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  className?: string;
}

export function QrCodeSvg({ value, size = 196, className = '' }: QrCodeSvgProps) {
  const { moduleCount, pathData } = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const data = qr.modules.data;
      let path = '';
      for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
          if (data[row * count + col]) {
            path += `M${col},${row}h1v1h-1z`;
          }
        }
      }
      return { moduleCount: count, pathData: path };
    } catch {
      return { moduleCount: 21, pathData: '' };
    }
  }, [value]);

  const quietZone = 2;
  const viewSize = moduleCount + quietZone * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="رمز الاستجابة السريعة للربط الفوري بالتلفاز"
      className={className}
    >
      <rect width={viewSize} height={viewSize} rx="2" fill="#F5F5F7" />
      <g transform={`translate(${quietZone}, ${quietZone})`}>
        <path d={pathData} fill="#040508" />
      </g>
    </svg>
  );
}
