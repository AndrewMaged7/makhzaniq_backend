/** `to=2026-12-31` means "through the end of that day" (UTC); a full timestamp is used as given. */
export const endOfRange = (to: string): Date => (/^\d{4}-\d{2}-\d{2}$/.test(to) ? new Date(`${to}T23:59:59.999Z`) : new Date(to));
