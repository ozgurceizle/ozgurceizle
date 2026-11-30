import type { SVGProps } from 'react';

/**
 * ±10 sn sarma ikonları: tek parça dairesel ok + ortada kalın "10".
 * Netflix / YouTube'daki gibi; işaret (+/-) yok, yön oktan anlaşılır.
 * Çizgi kalınlığı Phosphor "bold" ağırlığıyla uyumlu (24 birimde 2.2).
 */
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function SeekIcon({ size = 24, className, way, ...props }: IconProps & { way: 'back' | 'forward' }) {
  // Daire: merkez (12, 13), yarıçap 8. Ok tepeden başlar, 300° döner;
  // boşluk tepenin yanında kalır, ok ucu tepede.
  const back = way === 'back';
  const arc = back
    ? 'M12 5 A8 8 0 1 1 5.07 9'      // saat yönünde → geri sarma oku sola bakar
    : 'M12 5 A8 8 0 1 0 18.93 9';    // saat yönünün tersine → ileri
  const head = back ? 'M14.6 2.4 L12 5 L14.6 7.6' : 'M9.4 2.4 L12 5 L9.4 7.6';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path d={arc} />
      <path d={head} />
      <text
        x="12"
        y="16.1"
        fontSize="8.6"
        fontWeight="800"
        fontFamily="Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
        letterSpacing="-0.4"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
      >
        10
      </text>
    </svg>
  );
}

export function SeekBackward10Icon(props: IconProps) {
  return <SeekIcon {...props} way="back" />;
}

export function SeekForward10Icon(props: IconProps) {
  return <SeekIcon {...props} way="forward" />;
}
