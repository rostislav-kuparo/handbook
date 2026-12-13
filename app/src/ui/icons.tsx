// The few icons of the buttons, drawn (not font glyphs: those sit off the
// middle by the font's own metrics). 18 px, the text's colour.
import type { ReactNode } from 'react';

const Svg = ({ children, size = 18 }: { children: ReactNode; size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
    {children}
  </svg>
);

export const IconHelp = () => (
  <Svg>
    <path d="M8.6 9.2a3.5 3.5 0 1 1 5.2 3.05c-1.1.62-1.8 1.4-1.8 2.65" />
    <rect x="11.1" y="17.7" width="1.8" height="1.8" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconClose = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);

export const IconPlus = () => (
  <Svg>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const IconMore = () => (
  <Svg>
    <rect x="4" y="10.9" width="2.6" height="2.6" fill="currentColor" stroke="none" />
    <rect x="10.7" y="10.9" width="2.6" height="2.6" fill="currentColor" stroke="none" />
    <rect x="17.4" y="10.9" width="2.6" height="2.6" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconPrev = () => (
  <Svg>
    <path d="M14.5 6l-6 6 6 6" />
  </Svg>
);

export const IconNext = () => (
  <Svg>
    <path d="M9.5 6l6 6-6 6" />
  </Svg>
);

export const IconSave = () => (
  <Svg size={16}>
    <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
  </Svg>
);

export const IconAgain = () => (
  <Svg size={15}>
    <path d="M19 12a7 7 0 1 1-2.05-4.95M19 4v4.5h-4.5" />
  </Svg>
);
