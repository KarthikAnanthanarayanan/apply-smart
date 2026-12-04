// The app's icon set.
const line = { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const ArrowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth="2.2" {...line} aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

export const OutIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" strokeWidth="2.6" {...line} aria-hidden="true">
    <path d="M7 17L17 7M9 7h8v8" />
  </svg>
);

export const SearchIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" strokeWidth="2.2" {...line} aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </svg>
);

export const TickIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2.4" {...line} aria-hidden="true">
    <path d="M5 12l5 5L20 7" />
  </svg>
);

export const AlertIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" strokeWidth="2.6" {...line} aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v6M12 16.5v.5" />
  </svg>
);

export const CrossIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" strokeWidth="2.6" {...line} aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

export const UploadIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2.4" {...line} aria-hidden="true">
    <path d="M12 16V4M7 9l5-5 5 5" />
    <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
  </svg>
);

export const StarIcon = ({ size = 16 }: { size?: number }) => (
  <svg className="star" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path className="tw1" d="M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9z" fill="currentColor" />
    <path className="tw2" d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" fill="currentColor" />
  </svg>
);

export const EditIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" strokeWidth="2.2" {...line} aria-hidden="true">
    <path d="M4 20h4L19 9l-4-4L4 16z" />
  </svg>
);

export const BinIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" strokeWidth="2.2" {...line} aria-hidden="true">
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  </svg>
);

export const TargetIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2" {...line} aria-hidden="true">
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

// The account menu's icons.
const menuIcon = (path: string) => () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2" {...line} aria-hidden="true">
    <path d={path} />
  </svg>
);
export const LogInIcon = menuIcon("M15 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3");
export const SignOutIcon = menuIcon("M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9");
export const CreateProfileIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2" {...line} aria-hidden="true">
    <circle cx="10" cy="8" r="4" />
    <path d="M3 21c1.2-3.5 3.8-5.5 7-5.5 1.3 0 2.5.3 3.5.9M19 14v6M16 17h6" />
  </svg>
);
export const ProfileIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2" {...line} aria-hidden="true">
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
  </svg>
);

export const LogoIcon = () => (
  <svg width="32" height="32" viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="16" fill="#1A66DB" />
    <path d="M10 52L32 18L54 52Z" fill="#fff" />
    <path d="M32 18V8" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" />
    <path d="M32 8h11l-3 4 3 4H32z" fill="#fff" />
  </svg>
);

// Microsoft's four-square logo, as in its "Sign in with Microsoft" assets.
export const MicrosoftIcon = () => (
  <svg width="21" height="21" viewBox="0 0 21 21" aria-hidden="true">
    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
  </svg>
);

export const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z"
    />
    <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
    <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.9-6.1z" />
    <path
      fill="#34A853"
      d="M24 48c6.5 0 11.9-2.1 15.8-5.8l-7.4-5.7c-2.1 1.4-4.8 2.2-8.4 2.2-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"
    />
  </svg>
);
