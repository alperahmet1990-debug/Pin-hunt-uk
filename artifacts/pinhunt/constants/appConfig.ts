/**
 * Launch-time switches for Profile rows (issue #41).
 *
 * Hidden rows are kept in the code and simply gated here, so re-enabling one
 * is a one-line change.
 */

import { COMPANY } from '@/utils/legal';

/**
 * Support address for Contact us, account deletion and the age check (#941).
 * The same mailbox as the legal pages: set it once, in utils/legal.ts
 * (COMPANY.contactEmail, #940). Empty hides every row that would use it.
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

/**
 * "PinHunt support · v1.0.3 · update 1a2b3c4d": the subject of a Contact us
 * email (#941), so we know which version a report is about.
 */
export function contactSubject({ version, updateId }: { version: string; updateId?: string | null }): string {
  const update = updateId ? ` · update ${updateId.slice(0, 8)}` : '';
  return `PinHunt support · v${version}${update}`;
}
