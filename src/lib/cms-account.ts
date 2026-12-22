// Accounts the clinic CMS signs in (Admin → Operation → Marketing → CRM) have an
// address nobody can own: .invalid is reserved, and no mail is ever sent to it.
// Kept apart from cms-pass.ts so browser code can import it.
export const cmsEmail = (sid: string) => `cms-${sid}@cms.invalid`;
export const isCmsAccount = (email: string | null | undefined) =>
  /^cms-\d+-\d+@cms\.invalid$/.test(email ?? "");
