import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import AdminEditDrawer from '@/components/admin/AdminEditDrawer';
import { AdminField, AdminInput, AdminTextarea } from '@/components/admin/AdminField';
import { formatTicketCode } from '@/config/site';
import type { Ticket } from '@/types';
import { errorBanner, looksLikeEmail, primaryBtn } from './ticketAdmin';

export interface TicketDetailsInput {
  attendeeName: string;
  attendeeEmail: string;
  note: string;
}

const FORM_ID = 'ticket-details-form';

function TicketDetailsForm({
  ticket,
  onSave,
  onSavingChange,
}: {
  ticket: Ticket | null;
  onSave: (input: TicketDetailsInput) => Promise<void>;
  onSavingChange: (saving: boolean) => void;
}) {
  const [name, setName] = useState(ticket?.attendeeName ?? '');
  const [email, setEmail] = useState(ticket?.attendeeEmail ?? '');
  const [note, setNote] = useState(ticket?.note ?? '');
  // Said inside the drawer: the page's own banner is behind the drawer's backdrop, so a refused
  // save reported there looks like the Save button did nothing.
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("Please enter the attendee's name.");
      return;
    }
    if (email.trim() && !looksLikeEmail(email)) {
      setError('That email address does not look right. Check it, or leave it empty.');
      return;
    }

    setError(null);
    onSavingChange(true);
    try {
      await onSave({ attendeeName: name, attendeeEmail: email, note });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The ticket could not be saved. Please try again.');
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <form id={FORM_ID} onSubmit={submit} noValidate className="flex flex-col gap-4">
      {error && (
        <div role="alert" className={errorBanner}>
          {error}
        </div>
      )}

      {ticket && (
        <div className="rounded-xl border border-black/5 bg-white px-4 py-3">
          <p className="font-mono text-[11px] uppercase tracking-wide text-slate-400">Ticket code</p>
          <p className="mt-0.5 font-mono text-base font-semibold tracking-wider text-slate-900">{formatTicketCode(ticket.code)}</p>
          <p className="mt-1 text-xs text-slate-500">
            {ticket.responseId ? 'Issued from a registration.' : 'Added by hand.'} The code never changes, because it is what the
            QR on their ticket holds.
          </p>
        </div>
      )}

      <AdminField label="Name" required>
        <AdminInput value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={200} required />
      </AdminField>
      <AdminField label="Email" hint="Their ticket is sent here. Leave it empty if you will hand the ticket over in person.">
        <AdminInput
          type="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="off"
          placeholder="name@example.com"
        />
      </AdminField>
      <AdminField label="Note" hint="Only the team sees this, for example “Guest speaker” or “Paid at the door”.">
        <AdminTextarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </AdminField>
    </form>
  );
}

/** Adding a ticket by hand (a guest, a speaker, a walk-in), or correcting one's name, email or note. */
export default function TicketEditDrawer({
  open,
  ticket,
  onClose,
  onSave,
}: {
  open: boolean;
  /** null when adding a new ticket. */
  ticket: Ticket | null;
  onClose: () => void;
  onSave: (input: TicketDetailsInput) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);

  return (
    <AdminEditDrawer
      open={open}
      title={ticket ? 'Edit ticket' : 'Add a ticket'}
      subtitle={ticket ? 'Correct a name, an email address or the note.' : 'For a guest, a speaker or a walk-in who did not register.'}
      onClose={onClose}
      footer={
        <button type="submit" form={FORM_ID} disabled={saving} className={`${primaryBtn} w-full`}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {ticket ? 'Save changes' : 'Add ticket'}
        </button>
      }
    >
      {/* Keyed on the ticket, so opening another one starts from its own details, not the last draft. */}
      {open && <TicketDetailsForm key={ticket?.id ?? 'new'} ticket={ticket} onSave={onSave} onSavingChange={setSaving} />}
    </AdminEditDrawer>
  );
}
