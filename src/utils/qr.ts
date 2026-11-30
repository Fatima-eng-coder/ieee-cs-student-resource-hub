import QRCode from 'qrcode';
import { ticketUrl } from '@/config/site';

/**
 * QR codes for tickets.
 *
 * Error correction M and the standard four-module quiet zone: a short payload (a URL with a
 * 12-character code) keeps the code small and its modules large, which is what makes it scan
 * quickly on a cheap phone under hall lighting.
 */
const QR_OPTIONS = { errorCorrectionLevel: 'M' as const, margin: 4 };

/** A PNG data URL, for showing a QR on screen. */
export function qrDataUrl(text: string, width = 480): Promise<string> {
  return QRCode.toDataURL(text, { ...QR_OPTIONS, width });
}

/** The QR for a ticket, as a data URL. */
export function ticketQrDataUrl(code: string, width = 480): Promise<string> {
  return qrDataUrl(ticketUrl(code), width);
}

/** The QR for a ticket, as a PNG blob, for copying or downloading. */
export async function ticketQrBlob(code: string, width = 720): Promise<Blob> {
  const dataUrl = await ticketQrDataUrl(code, width);
  const response = await fetch(dataUrl);
  return response.blob();
}

/**
 * Puts an image on the clipboard so it can be pasted straight into an email.
 *
 * Only PNG is accepted by every browser's clipboard, which is why the QR is always made as PNG.
 * Returns false where image copying is not supported (older Firefox, some in-app browsers), so the
 * caller can offer a download instead of claiming it worked.
 */
export async function copyImageToClipboard(blob: Blob): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies rich text (for pasting into Gmail or Outlook with its formatting) with a plain-text
 * fallback. Falls back to plain text only where rich copying is not supported.
 */
export async function copyRichText(html: string, text: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Saves a blob as a file, through a temporary link. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // iOS asks "Download this file?" first and only reads the blob after the tap, so it is kept a while.
  setTimeout(() => URL.revokeObjectURL(url), 40_000);
}
