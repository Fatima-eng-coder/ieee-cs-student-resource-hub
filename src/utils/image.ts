/**
 * Downscale an image file to a compact JPEG data URL so a few images fit in
 * localStorage. Swap for a real upload (returning a hosted URL) with the backend.
 */
export function downscaleImage(file: File, maxDim = 1280, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas not supported'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Could not read image'));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

/** Below these, a photo is uploaded exactly as it was chosen. */
const UPLOAD_MAX_DIMENSION = 1600;
const UPLOAD_KEEP_BYTES = 1.2 * 1024 * 1024;

/**
 * Shrinks a phone photo before it is uploaded with a registration.
 *
 * A modern phone takes 12- to 50-megapixel pictures of 4 to 12 MB, and the form upload limit is
 * 10 MB, so without this a large share of candidates would be refused at the photo step -- the
 * one step of a registration form they cannot type their way around. 1600 pixels on the long side
 * at JPEG quality 0.85 is several times sharper than any screen the photo is shown on (a ticket,
 * the admin's table, the gate's face check) and comes out at a few hundred kilobytes.
 *
 * Browsers apply the camera's EXIF rotation when drawing an <img>, so the result is upright.
 * Transparent PNGs are flattened onto white rather than the black a JPEG would give them. Anything
 * that cannot be decoded here (an unusual format a browser cannot draw) is returned untouched for
 * the upload to accept or refuse on its own terms.
 */
export async function compressImageForUpload(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;

  let url = '';
  try {
    url = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Could not read image'));
      element.src = url;
    });

    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    if (longest <= UPLOAD_MAX_DIMENSION && file.size <= UPLOAD_KEEP_BYTES) return file;

    const scale = Math.min(1, UPLOAD_MAX_DIMENSION / longest);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;

    const stem = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${stem}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
