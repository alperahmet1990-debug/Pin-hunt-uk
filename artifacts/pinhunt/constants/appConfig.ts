/**
 * Launch-time switches for Profile rows (issue #41).
 *
 * Hidden rows are kept in the code and simply gated here, so re-enabling one
 * is a one-line change.
 */

import { COMPANY } from '@/utils/legal';

/**
 * Support address for "Contact us / Report a problem", account deletion and
 * the age check. It is the legal pages' contact email (#941), so there is one
 * address to set: COMPANY.contactEmail in utils/legal.ts. Empty hides the row.
 */
export const SUPPORT_EMAIL: string = COMPANY.contactEmail;

/** Rate the App row: re-enable at store launch, once a store listing exists. */
export const RATE_APP_ENABLED = false;

/** Export Collection row (plain-text share of Owned / For Trade / ISO pins). */
export const EXPORT_COLLECTION_ENABLED = true;

export function feedbackMailtoUrl(email: string = SUPPORT_EMAIL, subject = 'PinHunt feedback'): string | null {
  const trimmed = email.trim();
  if (!trimmed) return null;
  return `mailto:${trimmed}?subject=${encodeURIComponent(subject)}`;
}

/** True once a real support address is set. Screens must not promise "contact support" without it. */
export function hasSupportContact(email: string = SUPPORT_EMAIL): boolean {
  return email.trim().length > 0;
}
