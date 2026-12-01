import { useState, type MouseEvent, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { downloadFilename, downloadRoute, downloadThroughBlob, hasFile, openInNewTab } from '@/utils/files';

/*
 * Appended to whatever look the page gives the button, so a keyboard user can always see which
 * of the two document buttons they are on, whatever page they are on.
 */
const focusRing = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2';

/**
 * Read to screen readers after the visible label. A page that lists several documents shows the
 * same "Download" and "View in new tab" on each, and a list of identical link names is useless
 * when you cannot see which card each sits on.
 */
function SubjectText({ subject }: { subject?: string }) {
  const value = subject?.trim();
  return value ? <span className="sr-only">{`, ${value}`}</span> : null;
}

interface DownloadButtonProps {
  url?: string;
  /** What the file is, usually its title. Tidied into the saved file's name; the extension comes from the file. */
  filename?: string;
  /** Used when `filename` has nothing a file name can keep (empty, or only symbols). */
  fallbackName?: string;
  label: string;
  /** Names the document for screen readers when the page has more than one; see SubjectText. */
  subject?: string;
  icon?: ReactNode;
  className?: string;
  onClick?: () => void;
}

const isModifiedClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/**
 * Saves the file when one is actually uploaded; otherwise renders a clearly disabled control so
 * no button ever points to nothing.
 *
 * "Download" means the file lands in the visitor's downloads, not that it opens in the browser's
 * viewer -- that is what ViewFileButton beside it is for. How the file gets there depends on
 * where it is stored; see downloadRoute() in utils/files for the three cases.
 */
export default function DownloadButton({
  url,
  filename,
  fallbackName,
  label,
  subject,
  icon,
  className = '',
  onClick,
}: DownloadButtonProps) {
  const [preparing, setPreparing] = useState(false);

  if (hasFile(url)) {
    const source = url!.trim();
    const route = downloadRoute(source, downloadFilename(filename, source, fallbackName));

    if (route.kind === 'fetch') {
      /*
       * The link still points at the file and still opens in a new tab, so a middle-click,
       * a long-press "open in new tab" or a page with scripts blocked behaves exactly as the
       * button always did. Only a plain click is taken over to save the file instead.
       */
      const handleClick = async (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.();
        if (isModifiedClick(event)) return;
        event.preventDefault();
        if (preparing) return;

        setPreparing(true);
        try {
          await downloadThroughBlob(route.href, route.filename);
        } catch {
          openInNewTab(route.href);
        } finally {
          setPreparing(false);
        }
      };

      return (
        <a
          href={route.href}
          target="_blank"
          rel="noopener noreferrer"
          data-cursor="link"
          aria-busy={preparing || undefined}
          onClick={(event) => void handleClick(event)}
          className={`${className} ${focusRing}`}
        >
          {preparing ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : icon}
          {label}
          <SubjectText subject={subject} />
        </a>
      );
    }

    /*
     * No target here on purpose. Both remaining routes save the file without leaving the page:
     * a same-origin link honours `download`, and the Supabase attachment URL answers with
     * Content-Disposition: attachment. A new tab would only flash open and, on iOS and some
     * Android browsers, be left behind blank.
     */
    return (
      <a
        href={route.href}
        download={route.filename}
        data-cursor="link"
        onClick={onClick}
        className={`${className} ${focusRing}`}
      >
        {icon}
        {label}
        <SubjectText subject={subject} />
      </a>
    );
  }

  return (
    <span
      aria-disabled="true"
      title="Not uploaded yet"
      className={`${className} pointer-events-none cursor-not-allowed opacity-50`}
    >
      {icon}
      {label}
      <SubjectText subject={subject} />
      <span className="ml-1 text-[11px] font-normal opacity-80">· not uploaded</span>
    </span>
  );
}

interface ViewFileButtonProps {
  url?: string;
  label?: string;
  /** Names the document for screen readers when the page has more than one; see SubjectText. */
  subject?: string;
  icon?: ReactNode;
  className?: string;
}

/**
 * Opens the file in a new tab, in the browser's own viewer: what the Download buttons used to do.
 *
 * Kept as its own button because it is the better choice more often than it sounds -- a quick
 * look at a paper before deciding to keep it, or a phone where saving a PDF buries it in a
 * downloads folder the student never opens.
 *
 * Renders nothing when there is no file: the Download button beside it already says
 * "not uploaded", and two disabled controls saying the same thing is noise.
 */
export function ViewFileButton({ url, label = 'View in new tab', subject, icon, className = '' }: ViewFileButtonProps) {
  if (!hasFile(url)) return null;

  return (
    <a
      href={url!.trim()}
      target="_blank"
      rel="noopener noreferrer"
      data-cursor="link"
      className={`${className} ${focusRing}`}
    >
      {icon}
      {label}
      <SubjectText subject={subject} />
    </a>
  );
}
