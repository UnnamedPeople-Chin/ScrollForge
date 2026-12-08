import { useId, type SVGProps } from "react";

export type IconName =
  | "select"
  | "pan"
  | "crop"
  | "ocr"
  | "blur"
  | "highlight"
  | "text"
  | "pen"
  | "eraser"
  | "shapes"
  | "undo"
  | "redo"
  | "seams"
  | "save"
  | "saveall"
  | "copy"
  | "pdf"
  | "open"
  | "paste"
  | "sun"
  | "moon"
  | "capture"
  | "chev"
  | "minus"
  | "plus"
  | "snap"
  | "settings"
  | "pin"
  | "close"
  | "trash"
  | "reset"
  | "history"
  | "download"
  | "folder"
  | "check"
  | "file"
  | "path"
  | "slices"
  | "studio"
  | "monitor"
  | "scroll"
  | "timer"
  | "grip"
  | "arrowDown"
  | "arrowUp"
  | "Rectangle"
  | "Ellipse"
  | "Arrow"
  | "Line";

const PATHS: Record<IconName, string> = {
  select: "M4 4l16 6.5-6.5 1.6-1.6 6.5z",
  pan: "M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15",
  crop: "M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2",
  ocr: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 9h10M7 13h7M7 17h5",
  blur: "M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z",
  highlight: "m9 11-6 6v3h9l3-3M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4",
  text: "M4 7V4h16v3M9 20h6M12 4v16",
  pen: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  eraser: "m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21M22 21H7M5 11l9 9",
  shapes: "M3 3h8v8H3zM17 13a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  undo: "M3 7v6h6M3 13a9 9 0 1 0 3-7.7L3 8",
  redo: "M21 7v6h-6M21 13a9 9 0 1 1-3-7.7L21 8",
  seams: "M3 12h4M10 12h4M17 12h4M5 5h14M5 19h14",
  save: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2zM17 21v-8H7v8M7 3v5h8",
  saveall: "M4 8v11a2 2 0 0 0 2 2h10M8 3h9l3 3v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
  copy: "M8 8h12v12H8zM4 16V4h12",
  pdf: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4",
  open: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  paste: "M9 3h6v4H9zM7 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z",
  capture: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10",
  chev: "m6 9 6 6 6-6",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
  snap: "M4 8h3l2-3h6l2 3h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  pin: "M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  close: "M18 6 6 18M6 6l12 12",
  trash: "M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  reset: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2",
  download: "M12 3v12M7 11l5 5 5-5M5 21h14",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  check: "m5 12 5 5L20 7",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  path: "M4 17l6-5-6-5M12 19h8",
  slices: "M4 4h16v4H4zM4 10h16v4H4zM4 16h16v4H4z",
  studio: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM3 9h18",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  scroll: "M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4",
  timer: "M12 8v5l3 2M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM9 2h6",
  grip: "M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01",
  arrowDown: "M12 5v14M7 14l5 5 5-5",
  arrowUp: "M12 19V5M7 10l5-5 5 5",
  Rectangle: "M4 6h16v12H4z",
  Ellipse: "M12 5c4.7 0 8 3 8 7s-3.3 7-8 7-8-3-8-7 3.3-7 8-7z",
  Arrow: "M5 19L19 5M9 5h10v10",
  Line: "M5 19L19 5",
};

interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 16, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function CopyMorphIcon({ copied, size = 16 }: { copied: boolean; size?: number }) {
  return (
    <span className="icon-morph" aria-hidden="true">
      <span className={`icon-morph-layer ${copied ? "is-hidden" : "is-shown"}`}>
        <Icon name="copy" size={size} />
      </span>
      <span className={`icon-morph-layer ${copied ? "is-shown" : "is-hidden"}`}>
        <Icon name="check" size={size} />
      </span>
    </span>
  );
}

interface BrandMarkProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
  size?: number;
}

export function BrandMark({ size = 24, ...rest }: BrandMarkProps) {
  const uid = useId();
  const compact = size <= 28;
  const inset = compact ? 10 : 16;
  const box = 512 - inset * 2;
  const rx = 114;
  const rimSw = compact ? 14 : 10;
  const rimIn = inset + rimSw / 2;
  const rimBox = box - rimSw;
  const rimRx = rx - rimSw / 2;

  const bgId = `${uid}-bg`;
  const glowId = `${uid}-glow`;
  const rimId = `${uid}-rim`;
  const topId = `${uid}-top`;
  const botId = `${uid}-bot`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      focusable="false"
      data-brand-mark="scrollforge"
      {...rest}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="64"
          y1={inset}
          x2="448"
          y2={inset + box}
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#202B12" />
          <stop offset="48%" stopColor="#11160B" />
          <stop offset="100%" stopColor="#080A06" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="18%" r="68%">
          <stop offset="0%" stopColor="#C9F31D" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#C9F31D" stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={rimId}
          x1="256"
          y1={inset}
          x2="256"
          y2={inset + box}
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#6B8F29" stopOpacity="0.92" />
          <stop offset="45%" stopColor="#2E3F15" stopOpacity="0.74" />
          <stop offset="100%" stopColor="#1A240C" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={topId} x1="120" y1="98" x2="352" y2="288" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EEFF7A" />
          <stop offset="45%" stopColor="#C9F31D" />
          <stop offset="100%" stopColor="#9BD10A" />
        </linearGradient>
        <linearGradient id={botId} x1="230" y1="224" x2="392" y2="414" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D7FF36" />
          <stop offset="55%" stopColor="#B6E60F" />
          <stop offset="100%" stopColor="#7BB006" />
        </linearGradient>
      </defs>
      <rect x={inset} y={inset} width={box} height={box} rx={rx} fill={`url(#${bgId})`} />
      <rect x={inset} y={inset} width={box} height={box} rx={rx} fill={`url(#${glowId})`} />
      <rect
        x={rimIn}
        y={rimIn}
        width={rimBox}
        height={rimBox}
        rx={rimRx}
        stroke={`url(#${rimId})`}
        strokeWidth={rimSw}
      />
      <path
        fill={`url(#${topId})`}
        d="M 176 98 H 392 L 340 164 H 208 A 16 16 0 0 0 192 180 V 207 A 16 16 0 0 0 208 223 H 270 L 204 289 H 176 A 54 54 0 0 1 122 235 V 152 A 54 54 0 0 1 176 98 Z"
      />
      <path
        fill={`url(#${botId})`}
        d="M 336 414 H 120 L 172 348 H 304 A 16 16 0 0 0 320 332 V 305 A 16 16 0 0 0 304 289 H 242 L 308 223 H 336 A 54 54 0 0 1 390 277 V 360 A 54 54 0 0 1 336 414 Z"
      />
    </svg>
  );
}
