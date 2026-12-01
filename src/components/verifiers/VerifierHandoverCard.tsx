import { CircleCheck, TriangleAlert } from 'lucide-react';
import CopyButton from '@/components/verifiers/CopyButton';
import { GATE_URL, handoverText, type HandoverDetails } from '@/components/verifiers/verifierFormat';

function DetailRow({
  label,
  value,
  what,
  onCopied,
}: {
  label: string;
  value: string;
  what: string;
  onCopied?: () => void;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-black/5 px-4 py-3 last:border-b-0">
      <dt className="font-mono text-[10px] uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="flex items-center justify-between gap-3">
        {/* select-all so a long press on a phone takes the whole value, not one word of it */}
        <span className="min-w-0 select-all break-all font-mono text-sm font-semibold text-slate-900">{value}</span>
        <CopyButton text={value} what={what} iconOnly onCopied={onCopied} />
      </dd>
    </div>
  );
}

/**
 * The sign-in details for the person at the gate, shown once.
 *
 * Only a bcrypt hash of the password is kept, so after this card closes nobody -- the manager
 * included -- can read it again; a lost password means setting a new one. The card says that
 * before anything else, and "Copy all" puts the whole message on the clipboard in one go so the
 * manager is not stitching three copies together while somebody waits at the door.
 */
export default function VerifierHandoverCard({
  details,
  reason,
  onPasswordCopied,
}: {
  details: HandoverDetails;
  reason: 'created' | 'reset';
  /** Told when the password leaves this card, by its own button or by Copy all. */
  onPasswordCopied?: () => void;
}) {
  const who = details.displayName || details.username;

  return (
    <div className="flex flex-col gap-4">
      <div
        role="status"
        className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"
      >
        <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {reason === 'created'
            ? `${who} is ready. They can sign in at the gate link now.`
            : `The new password works now. ${who} has been signed out on every phone and needs it to sign back in.`}
        </span>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
        <p>
          <span className="font-semibold">This password will not be shown again.</span> Copy it now and send it
          privately. If it gets lost, reset it to make a new one.
        </p>
      </div>

      <dl className="overflow-hidden rounded-2xl border border-black/5 bg-white shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
        <DetailRow label="Gate link" value={GATE_URL} what="the gate link" />
        <DetailRow label="Username" value={details.username} what="the username" />
        <DetailRow label="Password" value={details.password} what="the password" onCopied={onPasswordCopied} />
        <div className="flex flex-col gap-1 px-4 py-3">
          <dt className="font-mono text-[10px] uppercase tracking-wide text-slate-400">Events</dt>
          <dd className="text-sm text-slate-700">{details.events}</dd>
        </div>
      </dl>

      <CopyButton
        text={handoverText(details)}
        what="all the sign-in details"
        label="Copy all"
        variant="primary"
        size="md"
        className="w-full"
        onCopied={onPasswordCopied}
      />
      <p className="-mt-2 text-xs text-slate-500">
        Copies the link, username, password and events as one message, ready to paste into a direct chat.
      </p>
    </div>
  );
}
