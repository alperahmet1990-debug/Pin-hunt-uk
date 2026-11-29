/**
 * Edition labels and the stored spellings each one matches.
 *
 * `pins.edition_type` is free text (001_schema.sql), so one edition can be
 * stored as a snake_case code ("limited_edition") or as a label ("Limited
 * Edition"). Browse offers a fixed list of options; each option knows every
 * stored spelling it should match.
 */
export interface EditionOption {
  /** Stable key used as the filter value. */
  key: string;
  label: string;
  /** Stored edition_type values this option matches. */
  stored: string[];
}

const option = (key: string, label: string): EditionOption => ({ key, label, stored: [label, key] });

export const EDITION_OPTIONS: EditionOption[] = [
  option('open_edition', 'Open Edition'),
  option('limited_edition', 'Limited Edition'),
  option('limited_release', 'Limited Release'),
  option('mystery', 'Mystery'),
  option('hidden_disney', 'Hidden Disney'),
];

export const EDITION_LABELS: Record<string, string> = {
  ...Object.fromEntries(EDITION_OPTIONS.map(o => [o.key, o.label])),
  unknown: 'Unknown',
};

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Display label for a stored value or an option key; unrecognised text is shown as stored. */
export function editionLabel(raw: string): string {
  return EDITION_LABELS[norm(raw)] ?? raw;
}

/** Stored values an option key matches, or null when the key is not an option. */
export function editionStoredValues(key: string): string[] | null {
  return EDITION_OPTIONS.find(o => o.key === key)?.stored ?? null;
}
