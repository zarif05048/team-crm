// Accounts the clinic CMS signs in (Admin → Operation → Marketing → CRM) have an
// address nobody can own: .invalid is reserved, and no mail is ever sent to it.
// Kept apart from cms-pass.ts so browser code can import it.
export const cmsEmail = (sid: string) => `cms-${sid}@cms.invalid`;
/** The provider's superadmin looking in on another clinic: may enter, but is not
 *  one of its team — left out of every list of people. */
export const guestEmail = (sid: string) => `guest-${sid}@cms.invalid`;
/** A clinical assistant's own Staff Portal account. The Staff Portal notifies them,
 *  and only on shift, so the CRM asks their phone for no pop-ups of its own. */
export const portalEmail = (sid: string) => `portal-${sid}@cms.invalid`;
export const portalSid = (email: string | null | undefined) => /^portal-(\d+-\d+)@cms\.invalid$/.exec(email ?? "")?.[1] ?? null;
export const isGuest = (email: string | null | undefined) => /^guest-\d+-\d+@cms\.invalid$/.test(email ?? "");
export const isCmsAccount = (email: string | null | undefined) =>
  /^(cms|portal)-\d+-\d+@cms\.invalid$/.test(email ?? "");
