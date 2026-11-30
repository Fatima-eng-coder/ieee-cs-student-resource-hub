import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Loader2, MailCheck, MailWarning, RefreshCw, TriangleAlert } from 'lucide-react';
import type { MailConnection } from '@/types';
import { CopyCommand } from './MailBits';
import { PROVIDER_LABEL, cardClass, secondaryButton } from './mailUi';

interface ConnectionCardProps {
  /** Null until the first check has come back. */
  connection: MailConnection | null;
  checking: boolean;
  onCheck: () => void;
}

/**
 * Whether the site can send email, and what to do about it if it cannot.
 *
 * There are two separate things that have to be true, and they fail differently: the send-mail
 * function has to be deployed (otherwise nothing answers at all), and it has to have a provider's
 * API key (otherwise it answers, but can only say no). Each state names the step that is missing,
 * so whoever reads it knows how far the setup got rather than just that it "isn't working".
 */
export default function ConnectionCard({ connection, checking, onCheck }: ConnectionCardProps) {
  const guideId = useId();
  const connected = Boolean(connection?.configured);
  // Open by default only once we know email is not connected: an admin who has already set it
  // up does not need eight steps in the way, and one who has not should not have to go looking.
  const [guideToggled, setGuideToggled] = useState<boolean | null>(null);
  const guideOpen = guideToggled ?? (connection !== null && !connected);

  let icon = <Loader2 className="h-5 w-5 animate-spin" />;
  let tone = 'bg-slate-100 text-slate-500';
  let title = 'Checking the email connection…';
  let body = 'This takes a moment.';

  if (connection && !connection.reachable) {
    icon = <TriangleAlert className="h-5 w-5" />;
    tone = 'bg-amber-100 text-amber-700';
    title = 'Email is not set up yet';
    body =
      'The site’s email service (the send-mail function) has not been deployed, so the site cannot send anything yet. Confirmation emails for new registrations wait in the Outbox until it is.';
  } else if (connection && !connection.configured && connection.provider) {
    // A provider key is set but the from address is missing or not an email address.
    icon = <MailWarning className="h-5 w-5" />;
    tone = 'bg-amber-100 text-amber-700';
    title = 'Almost there: no sending address set';
    body =
      'The email service has a provider key but no valid sending address. Set MAIL_FROM_EMAIL (for example events@ieeecscui.com, on the domain you verified with the provider) as shown below, then press Check again.';
  } else if (connection && !connection.configured) {
    icon = <MailWarning className="h-5 w-5" />;
    tone = 'bg-amber-100 text-amber-700';
    title = 'Almost there: no email provider connected';
    body =
      'The email service is deployed, but it has no provider key yet, so it cannot send. Set a Brevo (or Resend) API key as shown in step 5 below, then press Check again.';
  } else if (connection?.configured) {
    icon = <MailCheck className="h-5 w-5" />;
    tone = 'bg-emerald-100 text-emerald-700';
    title = 'Email is connected';
    const provider = connection.provider ? PROVIDER_LABEL[connection.provider] : 'your email provider';
    body = connection.from ? `Sending through ${provider}, from ${connection.from}.` : `Sending through ${provider}.`;
  }

  return (
    <section className={`${cardClass} p-4 sm:p-5`} aria-labelledby={`${guideId}-title`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`} aria-hidden="true">
            {icon}
          </span>
          <div className="min-w-0" aria-live="polite">
            <h2 id={`${guideId}-title`} className="font-display text-base font-bold text-slate-900">
              {title}
            </h2>
            <p className="mt-0.5 break-words text-sm text-slate-500">{body}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button type="button" onClick={onCheck} disabled={checking} className={secondaryButton}>
            <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setGuideToggled(!guideOpen)}
        aria-expanded={guideOpen}
        aria-controls={guideId}
        className="mt-4 flex w-full items-center justify-between gap-3 rounded-xl border border-black/5 bg-cream/60 px-4 py-3 text-left text-sm font-semibold text-slate-700 transition hover:border-ieee-orange/30 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
      >
        <span>{connected ? 'How email was connected (for the next committee)' : 'How to connect email'}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${guideOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      <div id={guideId} hidden={!guideOpen} className="mt-4">
        <SetupGuide />
      </div>
    </section>
  );
}

const stepClass = 'relative pl-9 text-sm leading-relaxed text-slate-600';
const stepNumberClass =
  'absolute left-0 top-0 flex h-6 w-6 items-center justify-center rounded-full bg-ieee-orange/10 font-mono text-xs font-bold text-ieee-orange';
const kbd = 'rounded bg-slate-100 px-1 py-0.5 font-mono text-[12px] text-slate-700';

/**
 * Written for whoever is on the committee next year, who may never have touched DNS. Each step
 * says where to click and why, because the two places this goes wrong -- a TXT record typed with
 * the domain on the end, and a key pasted with a typo -- both fail without saying so.
 */
function SetupGuide() {
  const steps = [
    <>
      Create a free account at{' '}
      <a href="https://www.brevo.com" target="_blank" rel="noreferrer" className="font-semibold text-ieee-orange hover:underline">
        brevo.com
      </a>{' '}
      with the <strong>society’s</strong> email address, not a personal one, so the account stays with the society when the
      committee changes.
    </>,
    <>
      In Brevo, open <strong>Senders &amp; Domains</strong>, add the domain <span className={kbd}>ieeecscui.com</span>, and
      keep that page open. Brevo lists a few <strong>TXT records</strong>: a Brevo code, <strong>DKIM</strong> and{' '}
      <strong>DMARC</strong>.
    </>,
    <>
      In Namecheap, go to <strong>Domain List → Manage</strong> (next to ieeecscui.com) <strong>→ Advanced DNS</strong>,
      and add each record with <strong>Add New Record → TXT Record</strong>. Namecheap adds “.ieeecscui.com” to the Host
      by itself, so type only the first part (for example <span className={kbd}>_dmarc</span>, or{' '}
      <span className={kbd}>@</span> for the domain itself). If a _dmarc record is already there, edit it rather than
      adding a second one. Then press <strong>Verify</strong> in Brevo; new records can take up to an hour to show up.
    </>,
    <>
      Create an API key in Brevo: <strong>SMTP &amp; API → API keys → Generate a new API key</strong>. Copy it straight
      away, as Brevo only shows it once.
    </>,
    <>
      Open a terminal in the project folder and run these two commands, replacing{' '}
      <span className={kbd}>YOUR_API_KEY</span> with the key you just copied:
      <CopyCommand command="npx supabase secrets set BREVO_API_KEY=YOUR_API_KEY MAIL_FROM_EMAIL=events@ieeecscui.com" />
      <CopyCommand command="npx supabase functions deploy send-mail --no-verify-jwt" />
      <span className="mt-2 block text-xs text-slate-500">
        If it asks you to sign in, run <span className={kbd}>npx supabase login</span> first. This needs someone with access
        to the society’s Supabase project, usually the web master.
      </span>
    </>,
    <>
      Come back to this page and press <strong>Check again</strong>. Then send yourself a test from any template, and set a
      reply-to address under <strong>Branding</strong> so replies reach someone who reads them.
    </>,
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h3 className="font-display text-sm font-bold text-slate-900">
          Recommended: Brevo{' '}
          <span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 align-middle font-sans text-[11px] font-semibold text-emerald-700">
            Free, 300 emails a day
          </span>
        </h3>
        <p className="mt-1 text-sm text-slate-500">
          Brevo only needs TXT records, so the society’s existing Namecheap email forwarding keeps working exactly as it does now.
        </p>
        <ol className="mt-4 flex flex-col gap-4">
          {steps.map((step, index) => (
            <li key={index} className={stepClass}>
              <span className={stepNumberClass} aria-hidden="true">
                {index + 1}
              </span>
              <span className="sr-only">Step {index + 1}: </span>
              {step}
            </li>
          ))}
        </ol>
        <p className="mt-4 rounded-xl border border-black/5 bg-cream/60 px-4 py-3 text-xs text-slate-500">
          The API key lives only in the email function’s secrets on Supabase. It is never part of the website’s code and is
          never shown on this page, so do not paste it anywhere else.
        </p>
      </div>

      <div>
        <h3 className="font-display text-sm font-bold text-slate-900">
          Alternative: Resend{' '}
          <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 align-middle font-sans text-[11px] font-semibold text-slate-600">
            Free, 100 emails a day
          </span>
        </h3>
        <p className="mt-1 text-sm text-slate-500">
          Resend also needs an <strong>MX record</strong>, and on Namecheap that conflicts with the email forwarding the
          society address relies on. Only choose it if you verify a subdomain (such as mail.ieeecscui.com) instead of the main
          domain. The steps are the same, with <span className={kbd}>RESEND_API_KEY</span> in place of BREVO_API_KEY:
        </p>
        <CopyCommand command="npx supabase secrets set RESEND_API_KEY=YOUR_API_KEY MAIL_FROM_EMAIL=events@mail.ieeecscui.com" />
      </div>

      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
        <p className="font-semibold">Until then, nothing has to wait</p>
        <p className="mt-1">
          The Share and copy buttons on the{' '}
          <Link to="/portal/tickets" className="font-semibold underline underline-offset-2 hover:text-emerald-900">
            Tickets
          </Link>{' '}
          page work without any email service: they give you each person’s email address, message and QR code to send from
          your own inbox.
        </p>
      </div>
    </div>
  );
}
