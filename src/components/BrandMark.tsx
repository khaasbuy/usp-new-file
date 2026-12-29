import officialLogoUrl from '../assets/us_printings_logo.png';
import officialLogoWhiteUrl from '../assets/us_printings_logo_white.png';

interface BrandMarkProps {
  /** Desired visual height of the logo image in pixels (width scales proportionally). */
  height?: number;
  /** Kept for backwards compatibility with older callers. */
  size?: number;
  /** True when rendered on a dark background (uses the transparent white logo). */
  light?: boolean;
  /** Optional subtitle/tagline shown beneath the logo. */
  tagline?: string;
  /** Kept for backwards compatibility; the official logo already includes the full wordmark. */
  showWordmark?: boolean;
  className?: string;
}

export function BrandMark({
  height,
  size = 34,
  light = true,
  tagline,
  className = '',
}: BrandMarkProps) {
  const logoHeight = height ?? size;

  return (
    <div className={`inline-flex flex-col items-start min-w-0 max-w-full ${className}`}>
      <div className="inline-flex items-center max-w-full">
        <img
          src={light ? officialLogoWhiteUrl : officialLogoUrl}
          alt="US Printings — عمر سلیم پرنٹنگ پریس"
          style={{ height: `${logoHeight}px` }}
          className="w-auto max-w-full object-contain block select-none"
          draggable={false}
        />
      </div>
      {tagline && (
        <span
          className={`text-[11px] truncate max-w-full mt-1.5 ${
            light ? 'text-slate-300' : 'text-slate-500'
          }`}
        >
          {tagline}
        </span>
      )}
    </div>
  );
}

/**
 * Compact inline brand logo for module headers, document previews, and About cards.
 * Always preserves the official logo's exact aspect ratio (1979 × 401) and transparency.
 */
export function OfficialLogo({
  className = 'h-7 w-auto',
  alt = 'US Printings — عمر سلیم پرنٹنگ پریس',
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={officialLogoUrl}
      alt={alt}
      className={`object-contain shrink-0 select-none ${className}`}
      draggable={false}
    />
  );
}
