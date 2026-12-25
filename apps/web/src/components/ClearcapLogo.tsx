interface ClearcapLogoProps {
  size?: number;
  subtitle?: string;
  showWordmark?: boolean;
}

export function ClearcapLogo({
  size = 34,
  subtitle = "Spend Controls & Escrow",
  showWordmark = true,
}: ClearcapLogoProps) {
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 11 }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        style={{ flexShrink: 0, display: "block" }}
      >
        <rect width="32" height="32" rx="7" fill="#1A1918" />
        <path
          d="M23.5 13.5V10.5C23.5 9.67 22.83 9 22 9H10C9.17 9 8.5 9.67 8.5 10.5V21.5C8.5 22.33 9.17 23 10 23H22C22.83 23 23.5 22.33 23.5 21.5V18.5"
          stroke="#FAF9F6"
          strokeWidth="2.8"
          strokeLinecap="square"
        />
        <rect x="13.5" y="14.4" width="11.5" height="3.2" rx="1.6" fill="#C85228" />
      </svg>

      {showWordmark && (
        <div>
          <div className="brand-name">Clearcap</div>
          {subtitle && <div className="brand-sub">{subtitle}</div>}
        </div>
      )}
    </div>
  );
}
