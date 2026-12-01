import { supabase } from '@/lib/supabase';
import type { PublicTicket, Ticket, TicketCounts, TicketStatus, TicketStatusChange } from '@/types';

/**
 * QR tickets, as the portal sees them.
 *
 * A ticket belongs to a registration form, usually to one response of it (added by hand for a
 * guest or a walk-in). The database issues the code and stamps every status change with who made
 * it -- an admin here or a verifier at a gate -- and keeps a log of them. RLS confines all of it
 * to content managers; the gate works through its own definer functions (verifierService).
 */

const ticketColumns =
  'id,form_id,response_id,code,attendee_name,attendee_email,photo_url,status,status_changed_at,status_changed_by_user,status_changed_by_verifier,note,created_at';

interface TicketRow {
  id: string;
  form_id: string;
  response_id: string | null;
  code: string;
  attendee_name: string;
  attendee_email: string;
  photo_url: string | null;
  status: TicketStatus;
  status_changed_at: string | null;
  status_changed_by_user: string | null;
  status_changed_by_verifier: string | null;
  note: string;
  created_at: string;
}

const toTicket = (row: TicketRow): Ticket => ({
  id: row.id,
  formId: row.form_id,
  responseId: row.response_id,
  code: row.code,
  attendeeName: row.attendee_name,
  attendeeEmail: row.attendee_email,
  photoUrl: row.photo_url,
  status: row.status,
  statusChangedAt: row.status_changed_at,
  statusChangedByUser: row.status_changed_by_user,
  statusChangedByVerifier: row.status_changed_by_verifier,
  note: row.note,
  createdAt: row.created_at,
});

/** Said whenever a write names a ticket the database no longer holds or would not let us touch. */
const STALE_MESSAGE = 'That ticket is no longer there, or you cannot change it. Reload the page to see what is stored.';

function friendlyError(error: { code?: string; message?: string }): Error {
  const lower = (error.message ?? '').toLowerCase();
  if (error.code === '42501' || lower.includes('row-level security') || lower.includes('permission denied')) {
    return new Error('Only content managers can manage tickets.');
  }
  if (lower.includes('tickets_status_check')) return new Error('That is not a valid ticket status.');
  if (lower.includes('network') || lower.includes('fetch')) {
    return new Error('We could not reach the server. Please check your connection and try again.');
  }
  return new Error(error.message || 'The tickets could not be updated right now. Please try again.');
}

async function refreshAuthSession(): Promise<void> {
  const { error } = await supabase.auth.refreshSession();
  if (error) console.warn('Could not refresh auth session before protected action', error);
}

export function countTickets(tickets: Ticket[]): TicketCounts {
  const counts: TicketCounts = { total: 0, present: 0, absent: 0, pending: 0, cancelled: 0 };
  for (const ticket of tickets) {
    counts[ticket.status] += 1;
    if (ticket.status !== 'cancelled') counts.total += 1;
  }
  return counts;
}

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  pending: 'Not checked in',
  present: 'Present',
  absent: 'Absent',
  cancelled: 'Cancelled',
};

const PAGE_SIZE = 1000;
const BULK_CHUNK = 100;

export interface ManualTicketInput {
  attendeeName: string;
  attendeeEmail: string;
  photoUrl?: string | null;
  note?: string;
}

export const ticketsService = {
  /** Every ticket of a form, read in pages: PostgREST returns at most 1000 rows per request. */
  async listForForm(formId: string): Promise<Ticket[]> {
    const rows: TicketRow[] = [];
    for (let page = 0; page < 50; page += 1) {
      const from = page * PAGE_SIZE;
      const { data, error } = await supabase
        .from('tickets')
        .select(ticketColumns)
        .eq('form_id', formId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (error) throw friendlyError(error);
      const batch = (data ?? []) as TicketRow[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return rows.map(toTicket);
  },

  /** Issues a ticket for every registration of the form that does not have one yet. */
  async issueForForm(formId: string): Promise<number> {
    await refreshAuthSession();
    const { data, error } = await supabase.rpc('issue_tickets_for_form', { p_form_id: formId });
    if (error) throw friendlyError(error);
    return typeof data === 'number' ? data : 0;
  },

  /** A ticket with no registration behind it: a guest, a speaker, a walk-in. */
  async createManual(formId: string, input: ManualTicketInput): Promise<Ticket> {
    const name = input.attendeeName.trim();
    if (!name) throw new Error("Please enter the attendee's name.");

    await refreshAuthSession();
    const { data: userData } = await supabase.auth.getUser();
    const { data, error } = await supabase
      .from('tickets')
      .insert({
        form_id: formId,
        attendee_name: name,
        attendee_email: input.attendeeEmail.trim().toLowerCase(),
        photo_url: input.photoUrl ?? null,
        note: input.note?.trim() ?? '',
        created_by: userData.user?.id ?? null,
      })
      .select(ticketColumns)
      .single();

    if (error) throw friendlyError(error);
    return toTicket(data as TicketRow);
  },

  /** Name, email and note can be corrected; the code and the registration behind it cannot. */
  async update(id: string, patch: { attendeeName?: string; attendeeEmail?: string; note?: string }): Promise<Ticket> {
    const payload: Record<string, unknown> = {};
    if (patch.attendeeName !== undefined) payload.attendee_name = patch.attendeeName.trim();
    if (patch.attendeeEmail !== undefined) payload.attendee_email = patch.attendeeEmail.trim().toLowerCase();
    if (patch.note !== undefined) payload.note = patch.note.trim();

    await refreshAuthSession();
    const { data, error } = await supabase.from('tickets').update(payload).eq('id', id).select(ticketColumns).maybeSingle();
    if (error) throw friendlyError(error);
    if (!data) throw new Error(STALE_MESSAGE);
    return toTicket(data as TicketRow);
  },

  /**
   * Changes the status from the portal. Who made the change and when is stamped by the database
   * (private.stamp_ticket_status), never sent from here, so it cannot be claimed falsely.
   */
  async setStatus(id: string, status: TicketStatus, from: TicketStatus): Promise<Ticket> {
    // Only from the status the admin was looking at: a row shown out of date must not quietly
    // restore a ticket somebody else cancelled meanwhile.
    const { data, error } = await supabase
      .from('tickets')
      .update({ status })
      .eq('id', id)
      .eq('status', from)
      .select(ticketColumns)
      .maybeSingle();
    if (error) throw friendlyError(error);
    // A refused UPDATE under RLS, or a status that moved on, returns no row rather than an error.
    if (!data) throw new Error(STALE_MESSAGE);
    return toTicket(data as TicketRow);
  },

  /**
   * Bulk status change. Never touches a cancelled ticket, whatever the page thought it was, and
   * goes in chunks so a "select all" on a big event stays inside the gateway's URL limit.
   */
  async setStatusMany(ids: string[], status: Exclude<TicketStatus, 'cancelled'>): Promise<Ticket[]> {
    if (ids.length === 0) return [];
    await refreshAuthSession();
    const out: Ticket[] = [];
    for (let i = 0; i < ids.length; i += BULK_CHUNK) {
      const { data, error } = await supabase
        .from('tickets')
        .update({ status })
        .in('id', ids.slice(i, i + BULK_CHUNK))
        .neq('status', 'cancelled')
        .select(ticketColumns);
      if (error) throw friendlyError(error);
      out.push(...((data ?? []) as TicketRow[]).map(toTicket));
    }
    return out;
  },

  async remove(id: string): Promise<void> {
    await refreshAuthSession();
    const { error, count } = await supabase.from('tickets').delete({ count: 'exact' }).eq('id', id);
    if (error) throw friendlyError(error);
    if (count === 0) throw new Error(STALE_MESSAGE);
  },

  async statusLog(ticketId: string): Promise<TicketStatusChange[]> {
    const { data, error } = await supabase
      .from('ticket_status_log')
      .select('id,ticket_id,from_status,to_status,by_user,by_verifier,changed_at')
      .eq('ticket_id', ticketId)
      .order('changed_at', { ascending: false })
      .limit(50);

    if (error) throw friendlyError(error);
    return (data ?? []).map((row) => ({
      id: row.id as number,
      ticketId: row.ticket_id as string,
      fromStatus: row.from_status as TicketStatus,
      toStatus: row.to_status as TicketStatus,
      byUser: row.by_user as string | null,
      byVerifier: row.by_verifier as string | null,
      changedAt: row.changed_at as string,
    }));
  },

  /**
   * Who made a change, by id: verifier accounts by their display name and portal users by theirs.
   * One read each, shared by the whole table.
   */
  async actorNames(): Promise<{ verifiers: Map<string, string>; users: Map<string, string> }> {
    const [verifiers, users] = await Promise.all([
      supabase.from('verifier_accounts').select('id,username,display_name'),
      supabase.from('profiles').select('id,name,role').neq('role', 'student'),
    ]);

    const verifierNames = new Map<string, string>();
    for (const row of (verifiers.data ?? []) as { id: string; username: string; display_name: string }[]) {
      verifierNames.set(row.id, row.display_name || row.username);
    }
    const userNames = new Map<string, string>();
    for (const row of (users.data ?? []) as { id: string; name: string }[]) {
      userNames.set(row.id, row.name);
    }
    return { verifiers: verifierNames, users: userNames };
  },

  /**
   * Live updates while a form's tickets are on screen, so the portal shows the gates' check-ins as
   * they happen. The payload is ignored and the caller re-reads; RLS decides what anyone is told.
   */
  subscribe(formId: string, onChange: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`tickets-sync-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets', filter: `form_id=eq.${formId}` }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(onChange, 250);
      })
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  },

  /** The public ticket page: event, name and status for whoever holds the code. */
  async getPublic(code: string): Promise<PublicTicket | null> {
    const { data, error } = await supabase.rpc('ticket_public', { p_code: code });
    if (error) throw new Error('This ticket could not be loaded right now. Please try again.');
    if (!data) return null;
    const row = data as { code: string; attendee_name: string; status: TicketStatus; status_changed_at: string | null; form_title: string };
    return {
      code: row.code,
      attendeeName: row.attendee_name,
      status: row.status,
      statusChangedAt: row.status_changed_at,
      formTitle: row.form_title,
    };
  },
};
