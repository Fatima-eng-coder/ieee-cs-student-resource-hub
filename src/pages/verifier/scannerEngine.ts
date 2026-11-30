import { prepareZXingModule } from '@yudiel/react-qr-scanner';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

/**
 * Where the gate's QR decoder comes from.
 *
 * The scanner reads codes with ZXing compiled to WebAssembly -- a file of about a megabyte -- and
 * by default fetches it from the jsDelivr CDN the first time a camera frame needs decoding. A gate
 * is the worst place for that: venue Wi-Fi and mobile data at a crowded entrance are slow, some
 * networks block third-party CDNs outright, and if that one request fails the camera shows a live
 * picture and silently never reads a thing. Serving the file from our own build means it comes
 * from the same host as the page, is cached with the rest of the site, and cannot drift out of
 * step with the decoder code that loads it.
 *
 * That last point is a real constraint: the .wasm file and the JavaScript glue that instantiates
 * it must be the same release. barcode-detector bundles the zxing-wasm 3.1.8 glue inside itself,
 * and package.json pins zxing-wasm to exactly 3.1.8 for this file -- upgrade the two together.
 *
 * The override has to be registered before the scanner builds its first BarcodeDetector, because
 * that constructor starts loading the module with whatever overrides are registered at the time
 * (the CDN, if none). So it runs when this module is evaluated, which is before any component in
 * the page renders. Only the verifier page imports this file, so nobody else downloads a decoder
 * they will never use; on the sign-in screen the download overlaps with the guard typing their
 * password, and the camera is ready to read by the time they reach it.
 */

let failed = false;

function loadDecoder(): void {
  failed = false;
  prepareZXingModule({
    overrides: {
      // A new function on every call, on purpose. The library caches the instantiated module
      // against these overrides and compares them field by field, so a retry with the same
      // function would be handed the cached, failed attempt instead of downloading again.
      locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path),
    },
    fireImmediately: true,
  }).catch(() => {
    // Nothing to show yet: the scanner's own detect() call rejects with the same failure, and
    // GateScanner turns that into a "could not start" panel whose Try again lands back here.
    failed = true;
  });
}

loadDecoder();

/**
 * Called by Try again on the scanner. Downloads the decoder again only if the last attempt failed
 * (no signal at the gate, usually); after a camera problem it does nothing, so the guard is not
 * made to wait for a megabyte they already have.
 */
export function retryScannerDecoder(): void {
  if (failed) loadDecoder();
}
