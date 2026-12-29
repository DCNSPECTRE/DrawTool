import type { SVGProps } from "react";

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

const base = (size = 18, props: IconProps = {}) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  ...props,
});

export function BrandLogo({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="brand-logo-svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="dt-bg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1e3a8a" />
          <stop offset="55%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#0c4a6e" />
        </linearGradient>
        <linearGradient id="dt-top" x1="16" y1="12" x2="48" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e0f2fe" />
          <stop offset="100%" stopColor="#7dd3fc" />
        </linearGradient>
        <linearGradient id="dt-left" x1="14" y1="22" x2="32" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#0369a1" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="14" fill="url(#dt-bg)" />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="13.25" stroke="#38bdf8" strokeOpacity="0.35" strokeWidth="1.5" />
      <path d="M10 22H54M10 38H54M22 10V54M42 10V54" stroke="#38bdf8" strokeOpacity="0.14" strokeWidth="1" />
      <polygon points="32,12 50,22.5 32,33 14,22.5" fill="url(#dt-top)" />
      <polygon points="14,22.5 32,33 32,52 14,41.5" fill="url(#dt-left)" />
      <polygon points="32,33 50,22.5 50,41.5 32,52" fill="#0f172a" fillOpacity="0.45" stroke="#e0f2fe" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M32 33L42 38.8M41 27.7L41 46.7M32 42.5L50 32" stroke="#7dd3fc" strokeOpacity="0.55" strokeWidth="1.2" strokeDasharray="2.5 2.5" />
      <path d="M32 12L50 22.5L50 41.5L32 52L14 41.5L14 22.5Z" stroke="#f8fafc" strokeWidth="2" strokeLinejoin="round" />
      <path d="M14 22.5L32 33L50 22.5M32 33V52" stroke="#f8fafc" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="32" cy="33" r="3.4" fill="#f97316" stroke="#fff7ed" strokeWidth="1.4" />
      <path d="M26 12H38M32 6V12" stroke="#f97316" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export const IconOpen = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
  </svg>
);

export const IconSave = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M5 4h11l3 3v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
    <path d="M8 4v5h7V4" />
    <rect x="7" y="13" width="10" height="7" />
  </svg>
);

export const IconUndo = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M9 14L4 9l5-5" />
    <path d="M4 9h10a6 6 0 1 1 0 12h-2" />
  </svg>
);

export const IconRedo = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M15 14l5-5-5-5" />
    <path d="M20 9H10a6 6 0 1 0 0 12h2" />
  </svg>
);

export const IconCube = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M12 2l8 4.5v11L12 22l-8-4.5v-11L12 2z" />
    <path d="M12 22V11" />
    <path d="M20 6.5L12 11 4 6.5" />
  </svg>
);

export const IconSection = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="4" y="4" width="16" height="16" rx="1" />
    <line x1="2" y1="12" x2="22" y2="12" strokeDasharray="3 2" />
    <path d="M18 12v-4l3 2" />
    <path d="M6 12v-4l-3 2" />
  </svg>
);

export const IconDetail = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <circle cx="10" cy="10" r="6" strokeDasharray="3 2" />
    <line x1="14.5" y1="14.5" x2="20" y2="20" />
    <circle cx="10" cy="10" r="2" />
  </svg>
);

export const IconBreak = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="2" y="7" width="20" height="10" rx="1" />
    <path d="M9 4l-1.5 5 2 3-2 4L9 20" />
    <path d="M15 4l-1.5 5 2 3-2 4L15 20" />
  </svg>
);

export const IconSelect = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M5 3l14 9-6 1.5L10.5 20 5 3z" />
  </svg>
);

export const IconPan = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M12 2v20M2 12h20" />
    <path d="M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3" />
  </svg>
);

export const IconMeasure = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="8" width="18" height="8" rx="1" />
    <path d="M7 8v3M11 8v4M15 8v3M19 8v4" />
  </svg>
);

export const IconLine = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <line x1="4" y1="20" x2="20" y2="4" />
    <circle cx="4" cy="20" r="2" fill="currentColor" />
    <circle cx="20" cy="4" r="2" fill="currentColor" />
  </svg>
);

export const IconPolyline = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <polyline points="3,18 9,7 15,15 21,5" />
    <circle cx="3" cy="18" r="1.5" fill="currentColor" />
    <circle cx="9" cy="7" r="1.5" fill="currentColor" />
    <circle cx="15" cy="15" r="1.5" fill="currentColor" />
    <circle cx="21" cy="5" r="1.5" fill="currentColor" />
  </svg>
);

export const IconRect = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="4" y="6" width="16" height="12" rx="1" />
  </svg>
);

export const IconCircle = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" />
  </svg>
);

export const IconArc = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M4 18A10 10 0 0 1 20 8" />
    <circle cx="4" cy="18" r="1.6" fill="currentColor" />
    <circle cx="20" cy="8" r="1.6" fill="currentColor" />
  </svg>
);

export const IconHatch = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="4" y="4" width="16" height="16" />
    <line x1="4" y1="10" x2="10" y2="4" />
    <line x1="4" y1="16" x2="16" y2="4" />
    <line x1="8" y1="20" x2="20" y2="8" />
    <line x1="14" y1="20" x2="20" y2="14" />
  </svg>
);

export const IconDim = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <line x1="4" y1="5" x2="4" y2="19" />
    <line x1="20" y1="5" x2="20" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
    <path d="M8 9l-3 3 3 3M16 9l3 3-3 3" />
  </svg>
);

export const IconAngle = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M4 19h16M4 19L15 5" />
    <path d="M12 19a8 8 0 0 0-3-6.2" />
  </svg>
);

export const IconBalloon = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <circle cx="15" cy="8" r="5" />
    <line x1="11.5" y1="11.5" x2="4" y2="20" />
    <circle cx="4" cy="20" r="1.5" fill="currentColor" />
  </svg>
);

export const IconGdt = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="2" y="8" width="20" height="8" />
    <line x1="8" y1="8" x2="8" y2="16" />
    <line x1="16" y1="8" x2="16" y2="16" />
    <circle cx="5" cy="12" r="1.8" />
    <path d="M5 9.2v5.6M2.2 12h5.6" strokeWidth={1.1} />
  </svg>
);

export const IconDatum = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="7" y="4" width="10" height="8" />
    <line x1="12" y1="12" x2="12" y2="16" />
    <polygon points="8,20 16,20 12,15" fill="currentColor" />
  </svg>
);

export const IconSurface = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M5 12l4 7 9-14h4" />
    <line x1="5" y1="12" x2="13" y2="12" />
  </svg>
);

export const IconWeld = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M3 18l5-7h13" />
    <path d="M12 11v6l5-6" />
  </svg>
);

export const IconTable = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="4" width="18" height="16" rx="1" />
    <line x1="3" y1="9" x2="21" y2="9" />
    <line x1="3" y1="14" x2="21" y2="14" />
    <line x1="9" y1="9" x2="9" y2="20" />
    <line x1="15" y1="9" x2="15" y2="20" />
  </svg>
);

export const IconSheet = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="4" width="18" height="16" rx="1" />
    <rect x="5" y="6" width="14" height="12" strokeWidth={1.1} />
    <rect x="12" y="13" width="7" height="5" strokeWidth={1.2} />
  </svg>
);

export const IconImport = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M12 3v12m0 0l-4-4m4 4l4-4" />
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

export const IconExport = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M12 15V3m0 0l-4 4m4-4l4 4" />
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

export const IconOffset = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M4 18V8h10" />
    <path d="M9 18v-5h10" strokeDasharray="2 2" />
  </svg>
);

export const IconMirror = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <line x1="12" y1="3" x2="12" y2="21" strokeDasharray="3 2" />
    <polygon points="4,17 9,7 9,17" />
    <polygon points="20,17 15,7 15,17" strokeDasharray="2 1" />
  </svg>
);

export const IconMove = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="11" width="7" height="7" strokeDasharray="2 1" />
    <rect x="14" y="6" width="7" height="7" />
    <path d="M10 12l4-2" />
  </svg>
);

export const IconFit = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    <rect x="8" y="8" width="8" height="8" strokeWidth={1.2} />
  </svg>
);

export const IconTheme = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
);

export const IconPanelLeft = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="4" width="18" height="16" rx="1.5" />
    <line x1="9" y1="4" x2="9" y2="20" />
  </svg>
);

export const IconPanelRight = ({ size, ...p }: IconProps) => (
  <svg {...base(size, p)}>
    <rect x="3" y="4" width="18" height="16" rx="1.5" />
    <line x1="15" y1="4" x2="15" y2="20" />
  </svg>
);
