import { Link } from 'react-router-dom';
import { ArrowRight, Camera } from 'lucide-react';
import TicketPass from '@/components/tickets/TicketPass';
import SaveTicketQrButton from '@/components/tickets/SaveTicketQrButton';

interface RegistrationTicketProps {
  code: string;
  eventTitle: string;
  attendeeName?: string | null;
}

/**
 * The ticket on the registration success screen, with the two things worth doing with it straight
 * away: keeping a copy of the QR, and opening the ticket page that will show the check-in.
 *
 * Its own module because it is the only part of the public form page that needs the QR library.
 * The form page is in the site's main bundle, and every visitor to every page would otherwise
 * download QR encoding for a screen only registrants ever reach; FormFillPage loads this lazily
 * instead, and starts fetching it as soon as it sees the form issues tickets.
 */
export default function RegistrationTicket({ code, eventTitle, attendeeName }: RegistrationTicketProps) {
  return (
    <>
      <TicketPass className="mt-6" code={code} eventTitle={eventTitle} attendeeName={attendeeName} />

      <div className="mt-6 grid w-full gap-2.5 sm:grid-cols-2">
        <SaveTicketQrButton code={code} />
        <Link
          reloadDocument
          to={`/t/${code}`}
          className="flex items-center justify-center gap-2 rounded-xl border border-black/10 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2"
        >
          Open my ticket <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      <p className="mt-4 flex w-full items-start gap-2 rounded-xl bg-white/70 px-4 py-3 text-xs leading-relaxed text-slate-600">
        <Camera className="mt-0.5 h-4 w-4 shrink-0 text-ieee-orange" aria-hidden="true" />
        <span>
          <strong className="font-semibold text-slate-800">Tip:</strong> take a screenshot of this ticket now, so you
          have it even with no signal at the venue. &ldquo;Open my ticket&rdquo; also shows whether you have been
          checked in.
        </span>
      </p>
    </>
  );
}
