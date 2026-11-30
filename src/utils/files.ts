const invalidFileUrls = new Set(['', '#', 'about:blank']);

export function hasFile(url?: string): boolean {
  const value = url?.trim() ?? '';
  return !invalidFileUrls.has(value.toLowerCase());
}

export function isDataUrl(url: string): boolean {
  return /^data:/i.test(url.trim());
}

export function isBlobUrl(url: string): boolean {
  return /^blob:/i.test(url.trim());
}

export function isPdf(url: string): boolean {
  const value = url.trim();
  return /^data:application\/pdf/i.test(value) || /\.pdf(?:[?#].*)?$/i.test(value);
}

export function isImage(url: string): boolean {
  const value = url.trim();
  return /^data:image\//i.test(value) || /\.(png|jpe?g|webp|gif|avif)(?:[?#].*)?$/i.test(value);
}

function parseUrl(url: string): URL | null {
  try {
    return typeof window === 'undefined' ? new URL(url) : new URL(url, window.location.href);
  } catch {
    return null;
  }
}

/** Whether a URL resolves to an http(s) address. A relative URL resolves against this page, so it counts. */
function isHttpUrl(url: string): boolean {
  const parsed = parseUrl(url.trim());
  return !!parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:');
}

function isSameOriginUrl(url: string): boolean {
  if (isDataUrl(url) || isBlobUrl(url)) return true;
  if (typeof window === 'undefined') return url.startsWith('/');
  return parseUrl(url)?.origin === window.location.origin;
}

export function getSafeDownloadAttribute(url?: string, filename?: string): string | boolean | undefined {
  if (!hasFile(url)) return undefined;
  const value = url!.trim();
  return isSameOriginUrl(value) ? filename || true : undefined;
}

/*
 * Downloads
 *
 * Every document on the site -- past papers, course description forms, lab manuals, date
 * sheets -- sits in a public Supabase bucket, which is a different origin from the site itself.
 * Browsers ignore the `download` attribute on a cross-origin link, so a plain <a download> to one
 * of those files only ever opened the PDF in the browser's viewer. That is why the old Download
 * buttons behaved exactly like "open in a new tab", and why a student on a phone often could not
 * get the file saved at all.
 *
 * Supabase will hand the file back as an attachment when the URL asks for it, so the reliable
 * route is to ask the server rather than to argue with the browser. Anything that is not one of
 * those URLs still gets a sensible path, worked out in downloadRoute() below.
 */

const SUPABASE_PUBLIC_OBJECT_PATH = '/storage/v1/object/public/';

/** Whether a URL is a file in a public Supabase bucket, the kind that can be asked to download. */
export function isSupabasePublicUrl(url: string): boolean {
  const value = url.trim();
  if (isDataUrl(value) || isBlobUrl(value)) return false;
  const parsed = parseUrl(value);
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return false;
  return parsed.pathname.includes(SUPABASE_PUBLIC_OBJECT_PATH);
}

const mimeExtensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

/**
 * The file's extension without the dot, lower-cased ("pdf"), or '' when the URL does not say.
 *
 * Read from the path rather than the whole string so a query such as `?t=123.5` or a hash can
 * never pass itself off as the extension.
 */
export function fileExtension(url?: string): string {
  const value = url?.trim() ?? '';
  if (isDataUrl(value)) {
    const mime = /^data:([^;,]+)/i.exec(value)?.[1]?.toLowerCase() ?? '';
    return mimeExtensions[mime] ?? '';
  }
  if (isBlobUrl(value)) return '';

  const path = parseUrl(value)?.pathname ?? value.split(/[?#]/, 1)[0];
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  return /\.([a-z0-9]{1,8})$/i.exec(lastSegment)?.[1]?.toLowerCase() ?? '';
}

/**
 * Lower-case, ASCII-only, dash-separated text, capped in length.
 *
 * ASCII only because the name travels through a query string and back out in a
 * Content-Disposition header, and not every browser and file system agrees on what to do with
 * anything else there. Decomposing first degrades an accented letter ("Aḥsan" -> "ahsan")
 * instead of deleting it, the same choice csvFilename() makes for exports.
 */
export function slugify(text: string, maxLength = 80): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
}

/**
 * The name a downloaded file is saved under: the title tidied into a slug, plus the file's own
 * extension, e.g. ("CS Semester 1 Final — Fall 2026", ".../ab12.pdf") -> "cs-semester-1-final-fall-2026.pdf".
 *
 * Never empty. A title made only of symbols, or written entirely in a script the slug cannot
 * keep, falls back to `fallback` and then to "document"; a file saved as ".pdf" is hidden on most
 * systems and looks like the download failed.
 *
 * The extension comes from the stored file, not from the title, because the bucket also holds
 * scanned papers as PNG or JPG and naming one of those ".pdf" would stop it opening.
 */
export function downloadFilename(name: string | undefined, url?: string, fallback = 'document'): string {
  const extension = fileExtension(url);
  let base = slugify(name ?? '');
  // A caller that already wrote the extension into the name ("timetable.pdf") should not get "timetable-pdf.pdf".
  if (extension && base.endsWith(`-${extension}`)) base = base.slice(0, -(extension.length + 1));
  base = base || slugify(fallback) || 'document';
  return extension ? `${base}.${extension}` : base;
}

/**
 * The same public URL with `download=<filename>` added, which makes Supabase answer with
 * Content-Disposition: attachment under that name.
 *
 * The existing query is kept exactly as it was, pair for pair, rather than rebuilt through
 * URLSearchParams: rebuilding re-encodes values (a space written as %20 comes back as "+"), and a
 * cache-busting or signed parameter that changes shape is a different URL to the server.
 */
export function supabaseDownloadUrl(url: string, filename: string): string {
  const parsed = parseUrl(url.trim());
  if (!parsed) return url.trim();

  const kept = parsed.search
    .slice(1)
    .split('&')
    .filter((pair) => pair !== '' && !/^download(?:=|$)/.test(pair));
  kept.push(`download=${encodeURIComponent(filename)}`);
  parsed.search = `?${kept.join('&')}`;
  return parsed.toString();
}

/**
 * How a Download button should get the file to the visitor.
 *
 * - attachment: a public Supabase file. The link points at the download URL and the server does
 *   the rest, so it works with scripts blocked and on phones, where a blob download is unreliable.
 * - link: same origin (or a data/blob URL), where the browser honours the `download` attribute.
 * - fetch: any other host. The browser would ignore `download` there, so the file is fetched and
 *   saved from memory; if the host refuses that (no CORS, offline), the file is opened instead so
 *   the visitor is never left with a button that did nothing.
 */
export type DownloadRoute =
  | { kind: 'attachment'; href: string; filename: string }
  | { kind: 'link'; href: string; filename: string }
  | { kind: 'fetch'; href: string; filename: string };

export function downloadRoute(url: string, filename: string): DownloadRoute {
  const href = url.trim();
  if (isSupabasePublicUrl(href)) return { kind: 'attachment', href: supabaseDownloadUrl(href, filename), filename };
  if (isSameOriginUrl(href)) return { kind: 'link', href, filename };
  // Anything that is not http(s) (javascript:, a custom scheme) stays a plain link, where React
  // refuses a javascript: href; the fetch route's fallback navigates by script and would not.
  if (!isHttpUrl(href)) return { kind: 'link', href, filename };
  return { kind: 'fetch', href, filename };
}

/*
 * Kept here rather than borrowed from utils/qr's downloadBlob: that module imports the QR
 * library at the top, and the papers and courses pages should not carry it just to save a PDF.
 */
function saveBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoking synchronously cancels the download in Safari; next tick is late enough.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

/**
 * Fetches a cross-origin file and saves it under `filename`. Throws when the host will not let
 * the page read it (no CORS headers, a 4xx/5xx, offline) so the caller can fall back.
 */
export async function downloadThroughBlob(url: string, filename: string): Promise<void> {
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(`The file could not be fetched (${response.status}).`);
  saveBlob(await response.blob(), filename);
}

/**
 * Opens a file in a new tab from script, with the opener cut the way rel="noopener" would.
 *
 * window.open(url, '_blank', 'noopener') always returns null, which makes a blocked popup
 * indistinguishable from a successful one. Opening a blank tab first, cutting its opener while
 * it is still same-origin, and only then sending it to the file keeps both: the new page cannot
 * reach back into this one, and a blocked popup is noticed. When it is blocked -- likely after a
 * slow failed fetch has used up the click's permission to open windows -- the file opens in this
 * tab instead, which beats a button that silently does nothing.
 */
export function openInNewTab(url: string): void {
  // Navigating by script skips the checks React makes on an href, so only http(s) gets through.
  if (!isHttpUrl(url)) return;
  const opened = window.open('', '_blank');
  if (!opened) {
    window.location.assign(url);
    return;
  }
  try {
    opened.opener = null;
    opened.location.replace(url);
  } catch {
    opened.close();
    window.location.assign(url);
  }
}
