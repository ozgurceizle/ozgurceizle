import type { SVGProps } from 'react';

export function SeekBackward10Icon({ size = 20, className, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* Geri sarma dairesel oku */}
      <path d="M12 4.5A7.5 7.5 0 1 0 19.5 12" />
      <polyline points="12 1.5 12 5.5 8 5.5" strokeWidth="1.8" />
      {/* -10 yazısı */}
      <text
        x="12"
        y="14.2"
        fontSize="7.5"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
      >
        -10
      </text>
    </svg>
  );
}

export function SeekForward10Icon({ size = 20, className, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* İleri sarma dairesel oku */}
      <path d="M12 4.5A7.5 7.5 0 1 1 4.5 12" />
      <polyline points="12 1.5 12 5.5 16 5.5" strokeWidth="1.8" />
      {/* +10 yazısı */}
      <text
        x="12"
        y="14.2"
        fontSize="7.5"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
      >
        +10
      </text>
    </svg>
  );
}
