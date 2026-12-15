export interface Accent {
  color: string;
  /** Readable on `color`. */
  text: string;
  /** For links on white: the shop's colour, or the default when that would be too light to read. */
  link: string;
}

/** Accepts only `#rrggbb`. Contrast follows WCAG: at least 4.5:1 for text. */
export function readAccent(value: string | undefined): Accent | undefined {
  const hex = value?.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!hex) return undefined;
  const [r = 0, g = 0, b = 0] = hex.slice(1).map((part) => {
    const c = Number.parseInt(part, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return {
    color: hex[0],
    text: luminance > 0.179 ? '#000000' : '#ffffff',
    // The limit is for the light grey contact box, which is slightly darker than white.
    link: luminance < 0.16 ? hex[0] : '#1d4ed8',
  };
}
