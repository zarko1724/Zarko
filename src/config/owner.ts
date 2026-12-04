/**
 * Owner account email allowed to sign into the hidden Owner Dashboard.
 * Update this constant (or set VITE_OWNER_EMAIL) and keep the matching
 * email in firestore.rules -> isOwner().
 */
export const OWNER_EMAIL = 'nexthorizon360@gmail.com';

export function isOwnerEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === OWNER_EMAIL.trim().toLowerCase();
}
