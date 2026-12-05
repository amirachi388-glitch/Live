import { useEffect, useState } from 'react';

interface OdometerDigitProps {
  digit: string;
  delayMs?: number;
  heightEm?: number;
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

function OdometerDigit({ digit, delayMs = 0, heightEm = 1.15 }: OdometerDigitProps) {
  const isNumeric = digit >= '0' && digit <= '9';
  const targetIndex = isNumeric ? Number(digit) : 0;
  const [renderedIndex, setRenderedIndex] = useState<number>(0);

  useEffect(() => {
    if (!isNumeric) return;
    const raf = requestAnimationFrame(() => {
      setRenderedIndex(targetIndex);
    });
    return () => cancelAnimationFrame(raf);
  }, [targetIndex, isNumeric]);

  if (!isNumeric) {
    return (
      <span
        className="inline-flex items-center justify-center align-top"
        style={{ height: `${heightEm}em`, lineHeight: `${heightEm}em` }}
      >
        {digit}
      </span>
    );
  }

  return (
    <span
      className="inline-block overflow-hidden align-top"
      style={{ height: `${heightEm}em`, lineHeight: `${heightEm}em` }}
      aria-hidden="true"
    >
      <span
        className="flex flex-col will-change-transform"
        style={{
          transform: `translate3d(0, -${renderedIndex * heightEm}em, 0)`,
          transition: `transform 520ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms`,
        }}
      >
        {DIGITS.map((d) => (
          <span
            key={d}
            className="block text-center"
            style={{ height: `${heightEm}em`, lineHeight: `${heightEm}em` }}
          >
            {d}
          </span>
        ))}
      </span>
    </span>
  );
}

interface OdometerTextProps {
  value: string;
  className?: string;
  staggerMs?: number;
  spaced?: boolean;
  ariaLabel?: string;
}

/**
 * Rolling Odometer display for 4-digit TV pairing codes and subtitle sync offsets.
 * Uses pure GPU translate3d transforms with tabular numerals and LTR layout.
 */
export function OdometerText({
  value,
  className = '',
  staggerMs = 45,
  spaced = false,
  ariaLabel,
}: OdometerTextProps) {
  const chars = value.split('');

  return (
    <span
      dir="ltr"
      aria-label={ariaLabel ?? value}
      className={`inline-flex items-center font-mono-num tabular-nums ${
        spaced ? 'gap-3 sm:gap-5' : 'gap-0'
      } ${className}`}
    >
      {chars.map((char, idx) => (
        <OdometerDigit key={`${idx}-${chars.length}`} digit={char} delayMs={idx * staggerMs} />
      ))}
    </span>
  );
}
