/**
 * The site's canonical address, and the ticket helpers that depend on it.
 *
 * Anything that leaves the site -- a QR printed on a ticket, a link in an email -- has to point at
 * one address that will keep working. The site is reachable on two (ieeecscui.com and the older
 * ieeecscui.vercel.app), and each keeps its own sign-in, so a link built from whichever one the
 * admin happened to be on would send people to a different place depending on who made it.
 * VITE_SITE_URL overrides it for a preview deployment.
 */
export const SITE_URL = (import.meta.env.VITE_SITE_URL as string | undefined)?.replace(/\/+$/, '') || 'https://ieeecscui.com';

/** A ticket code as people read it: XXXX-XXXX-XXXX. */
export function formatTicketCode(code: string): string {
  const clean = normalizeTicketCode(code);
  return clean.length === 12 ? `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8)}` : clean;
}

/**
 * Reduces whatever was typed or scanned to the 12 stored characters -- the same rules as
 * private.normalize_ticket_code(): the last path segment of a ticket link, upper-cased,
 * separators dropped, and O, I and L read as the digits 0, 1 and 1.
 */
export function normalizeTicketCode(input: string): string {
  const lastSegment = input.trim().replace(/[?#].*$/, '').replace(/^.*\//, '');
  return lastSegment
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/** Twelve characters of the ticket alphabet (Crockford base32: no I, L, O or U). */
export function isTicketCode(code: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(code);
}

/** The ticket page a QR opens when scanned with an ordinary phone camera. */
export function ticketUrl(code: string): string {
  return `${SITE_URL}/t/${normalizeTicketCode(code)}`;
}
