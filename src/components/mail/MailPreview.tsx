import { useMemo, useState } from 'react';
import { FileText, Monitor, Smartphone } from 'lucide-react';
import { useMeasuredWidth } from '@/hooks/useMeasuredWidth';
import type { RenderedMail } from '@/services/mailService';

type PreviewView = 'desktop' | 'phone' | 'text';

/**
 * Widths the email is laid out at. 640 is a typical desktop reading pane (the email itself stops
 * at 600); 375 is the narrowest common phone. The frame is drawn at that real width and scaled to
 * fit, because squeezing a "desktop" preview into a 450px column would quietly show the phone
 * layout under the desktop label.
 */
const FRAME_WIDTH: Record<Exclude<PreviewView, 'text'>, number> = { desktop: 640, phone: 375 };
const FRAME_HEIGHT = 640;

const views: { id: PreviewView; label: string; icon: typeof Monitor }[] = [
  { id: 'desktop', label: 'Desktop', icon: Monitor },
  { id: 'phone', label: 'Phone', icon: Smartphone },
  { id: 'text', label: 'Plain text', icon: FileText },
];

interface MailPreviewProps {
  rendered: RenderedMail;
  senderName: string;
}

export default function MailPreview({ rendered, senderName }: MailPreviewProps) {
  const [view, setView] = useState<PreviewView>('desktop');
  const [boxRef, boxWidth] = useMeasuredWidth<HTMLDivElement>();

  /**
   * Links open in a new tab. The frame is sandboxed with no scripts and no access to the portal,
   * so the email's HTML -- which carries text people typed -- can never touch the admin's session;
   * popups are the one thing allowed, so clicking "Open your ticket" in a preview still goes
   * somewhere instead of loading the ticket page inside a 640px box.
   */
  const srcDoc = useMemo(() => rendered.html.replace('<head>', '<head><base target="_blank" />'), [rendered.html]);

  const frameWidth = view === 'text' ? 0 : FRAME_WIDTH[view];
  const scale = boxWidth > 0 && frameWidth > 0 ? Math.min(1, boxWidth / frameWidth) : 1;
  const offset = boxWidth > 0 ? Math.max(0, (boxWidth - frameWidth * scale) / 2) : 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-slate-500">Preview</p>
        <div role="group" aria-label="Preview size" className="inline-flex rounded-xl border border-black/5 bg-white p-1">
          {views.map(({ id, label, icon: ViewIcon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange ${
                view === id ? 'bg-ieee-orange text-white' : 'text-slate-500 hover:text-ieee-orange'
              }`}
            >
              <ViewIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <dl className="rounded-xl border border-black/5 bg-white px-4 py-3 text-sm">
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 text-slate-400">From</dt>
          <dd className="min-w-0 truncate font-medium text-slate-700">{senderName}</dd>
        </div>
        <div className="mt-1 flex gap-2">
          <dt className="w-16 shrink-0 text-slate-400">Subject</dt>
          <dd className="min-w-0 break-words font-semibold text-slate-900">
            {rendered.subject || <span className="font-normal italic text-slate-400">No subject yet</span>}
          </dd>
        </div>
      </dl>

      {/* Always rendered, so the width is measured even while the plain-text view is showing. */}
      <div ref={boxRef}>
        {view === 'text' ? (
          <div className="rounded-xl border border-black/5 bg-white">
            <p className="border-b border-black/5 px-4 py-2 text-xs text-slate-400">
              The plain-text copy sent alongside, for email apps that do not show formatting.
            </p>
            <pre className="max-h-[640px] overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-sans text-sm leading-relaxed text-slate-700">
              {rendered.text || 'The message is empty.'}
            </pre>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-black/5 bg-[#f4f2ec]" style={{ height: FRAME_HEIGHT * scale }}>
            <iframe
              title={`Email preview, ${view === 'phone' ? 'phone' : 'desktop'} width`}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcDoc={srcDoc}
              className="block border-0 bg-[#f4f2ec]"
              style={{
                width: frameWidth,
                height: FRAME_HEIGHT,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
                marginLeft: offset,
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
