import { supabase } from '@/lib/supabase';
import type {
  GateCheckInResult,
  GateForm,
  GateSession,
  GateTicket,
  TicketCounts,
  TicketStatus,
  VerifierAccount,
} from '@/types';

/**
 * Verifier accounts and the gate.
 *
 * A verifier is not a Supabase login. Security staff must never be able to open the portal, and
 * creating an auth user for somebody else needs the service key, which never leaves the server.
 * So managers create a username and password here, the database stores a bcrypt hash of it, and
 * the /verifier page signs in through verifier_login(), which hands back a session token. Every
 * gate call carries that token; the definer functions behind them check it, and the account's
 * event list, on every call.
 */

// ---------------------------------------------------------------------------------------------
// The gate (used on /verifier, signed out of Supabase or not)
// ---------------------------------------------------------------------------------------------

const SESSION_KEY = 'ieeecscui:verifier-session';

/** Raised when the token is missing, expired, or the account was switched off. */
export class GateSessionError extends Error {}

function gateError(error: { code?: string; message?: string }): Error {
  const message = error.message || 'Something went wrong. Please try again.';
  if (error.code === '28000') return new GateSessionError(message);
  const lower = message.toLowerCase();
  if (lower.startsWith('aborterror')) {
    return new Error('No answer from the server. Check the phone has internet, then try again.');
  }
  // Chrome says "Failed to fetch", Firefox "NetworkError…", Safari "Load failed".
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('failed to') || lower.includes('load failed')) {
    return new Error('No connection. Check the phone has internet, then try again.');
  }
  return new Error(message);
}

/**
 * A deadline for one gate call. Venue Wi-Fi and mobile data stall rather than fail, and without
 * this a guard could stare at a spinner for minutes. An AbortController rather than
 * AbortSignal.timeout() because the latter is missing on iOS 15. A retry after a check-in that did
 * land is safe: the second call answers already_present.
 */
function gateDeadline(ms = 12_000): AbortSignal {
  const controller = new AbortController();
  window.setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

interface GateTicketRow {
  id: string;
  code: string;
  form_id: string;
  form_title: string | null;
  attendee_name: string;
  photo_url: string | null;
  status: TicketStatus;
  status_changed_at: string | null;
  status_changed_by: string | null;
}

const toGateTicket = (row: GateTicketRow): GateTicket => ({
  id: row.id,
  code: row.code,
  formId: row.form_id,
  formTitle: row.form_title ?? '',
  attendeeName: row.attendee_name,
  photoUrl: row.photo_url,
  status: row.status,
  statusChangedAt: row.status_changed_at,
  statusChangedBy: row.status_changed_by,
});

interface SessionPayload {
  verifier: { id: string; username: string; display_name: string };
  forms: GateForm[];
}

function readStored(): GateSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as GateSession;
    if (!session?.token || !session.expiresAt || new Date(session.expiresAt).getTime() <= Date.now()) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function store(session: GateSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // A private window may refuse storage; the gate still works until the tab is closed.
  }
}

export const gateService = {
  /** The session saved on this device, if it has not expired. Not yet re-checked with the server. */
  stored(): GateSession | null {
    return readStored();
  },

  async login(username: string, password: string): Promise<GateSession> {
    const { data, error } = await supabase
      .rpc('verifier_login', {
        p_username: username.trim().toLowerCase(),
        p_password: password,
      })
      .abortSignal(gateDeadline());
    if (error) throw gateError(error);

    const payload = (data ?? {}) as { error?: string; token?: string; expires_at?: string } & Partial<SessionPayload>;
    if (payload.error) throw new Error(payload.error);
    if (!payload.token || !payload.expires_at || !payload.verifier) {
      throw new Error('The sign-in did not complete. Please try again.');
    }

    const session: GateSession = {
      token: payload.token,
      expiresAt: payload.expires_at,
      verifier: {
        id: payload.verifier.id,
        username: payload.verifier.username,
        displayName: payload.verifier.display_name,
      },
      forms: payload.forms ?? [],
    };
    store(session);
    return session;
  },

  /** Re-checks a saved session with the server and refreshes the events it may work. */
  async refresh(session: GateSession): Promise<GateSession> {
    const { data, error } = await supabase
      .rpc('verifier_session', { p_token: session.token })
      .abortSignal(gateDeadline());
    // The guard may have signed out, or someone else signed in on this phone, while this was in
    // flight; the answer then belongs to a session that is no longer the stored one.
    const stillStored = readStored()?.token === session.token;
    if (error) {
      const failure = gateError(error);
      if (failure instanceof GateSessionError && stillStored) store(null);
      throw failure;
    }
    const payload = data as SessionPayload;
    const next: GateSession = {
      ...session,
      verifier: {
        id: payload.verifier.id,
        username: payload.verifier.username,
        displayName: payload.verifier.display_name,
      },
      forms: payload.forms ?? [],
    };
    if (stillStored) store(next);
    return next;
  },

  async logout(session: GateSession | null): Promise<void> {
    store(null);
    if (session) {
      await supabase.rpc('verifier_logout', { p_token: session.token });
    }
  },

  /** Scan to admit: one atomic call that admits a valid ticket or says why not. */
  async checkIn(session: GateSession, code: string, formId: string): Promise<GateCheckInResult> {
    const { data, error } = await supabase
      .rpc('verifier_check_in', {
        p_token: session.token,
        p_code: code,
        p_form_id: formId,
      })
      .abortSignal(gateDeadline());
    if (error) throw gateError(error);

    const payload = data as { result: string; ticket?: GateTicketRow; form_title?: string };
    switch (payload.result) {
      case 'admitted':
      case 'already_present':
      case 'cancelled':
      case 'wrong_event':
        return { result: payload.result, ticket: toGateTicket(payload.ticket as GateTicketRow) };
      case 'not_allowed':
        return { result: 'not_allowed', formTitle: payload.form_title ?? '' };
      default:
        return { result: 'not_found' };
    }
  },

  /** Corrections at the gate: undo an admission, mark absent, back to not checked in. */
  async setStatus(session: GateSession, ticketId: string, status: Exclude<TicketStatus, 'cancelled'>): Promise<GateTicket> {
    const { data, error } = await supabase
      .rpc('verifier_set_status', {
        p_token: session.token,
        p_ticket_id: ticketId,
        p_status: status,
      })
      .abortSignal(gateDeadline());
    if (error) throw gateError(error);
    return toGateTicket((data as { ticket: GateTicketRow }).ticket);
  },

  async stats(session: GateSession, formId: string): Promise<TicketCounts> {
    const { data, error } = await supabase
      .rpc('verifier_stats', { p_token: session.token, p_form_id: formId })
      .abortSignal(gateDeadline());
    if (error) throw gateError(error);
    const row = (data ?? {}) as Partial<TicketCounts>;
    return {
      total: row.total ?? 0,
      present: row.present ?? 0,
      absent: row.absent ?? 0,
      pending: row.pending ?? 0,
      cancelled: row.cancelled ?? 0,
    };
  },
};

// ---------------------------------------------------------------------------------------------
// Managing verifier accounts (portal, content managers only)
// ---------------------------------------------------------------------------------------------

// Explicit columns: the table's password hash is not granted to any client role, so `select=*`
// would be refused outright.
const accountColumns = 'id,username,display_name,form_ids,is_active,locked_until,last_login_at,created_at';

interface AccountRow {
  id: string;
  username: string;
  display_name: string;
  form_ids: string[] | null;
  is_active: boolean;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
}

const toAccount = (row: AccountRow): VerifierAccount => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  formIds: row.form_ids,
  isActive: row.is_active,
  lockedUntil: row.locked_until,
  lastLoginAt: row.last_login_at,
  createdAt: row.created_at,
});

function accountError(error: { code?: string; message?: string }): Error {
  const lower = (error.message ?? '').toLowerCase();
  if (error.code === '42501' || lower.includes('row-level security') || lower.includes('permission denied')) {
    return new Error('Only content managers can manage verifier accounts.');
  }
  return new Error(error.message || 'The verifier account could not be saved. Please try again.');
}

async function refreshAuthSession(): Promise<void> {
  const { error } = await supabase.auth.refreshSession();
  if (error) console.warn('Could not refresh auth session before protected action', error);
}

export interface VerifierAccountInput {
  username: string;
  displayName: string;
  password: string;
  /** Empty or null means every form that issues tickets. */
  formIds: string[] | null;
}

export const verifierAccountsService = {
  async list(): Promise<VerifierAccount[]> {
    const { data, error } = await supabase.from('verifier_accounts').select(accountColumns).order('created_at', { ascending: true });
    if (error) throw accountError(error);
    return ((data ?? []) as AccountRow[]).map(toAccount);
  },

  async create(input: VerifierAccountInput): Promise<VerifierAccount> {
    await refreshAuthSession();
    const { data, error } = await supabase.rpc('create_verifier_account', {
      p_username: input.username.trim().toLowerCase(),
      p_display_name: input.displayName.trim(),
      p_password: input.password,
      p_form_ids: input.formIds && input.formIds.length > 0 ? input.formIds : null,
    });
    if (error) throw accountError(error);

    const { data: row, error: readError } = await supabase.from('verifier_accounts').select(accountColumns).eq('id', data as string).single();
    if (readError) throw accountError(readError);
    return toAccount(row as AccountRow);
  },

  async update(id: string, patch: { displayName?: string; formIds?: string[] | null; isActive?: boolean }): Promise<VerifierAccount> {
    const payload: Record<string, unknown> = {};
    if (patch.displayName !== undefined) payload.display_name = patch.displayName.trim();
    if (patch.formIds !== undefined) payload.form_ids = patch.formIds && patch.formIds.length > 0 ? patch.formIds : null;
    if (patch.isActive !== undefined) payload.is_active = patch.isActive;

    await refreshAuthSession();
    const { data, error } = await supabase.from('verifier_accounts').update(payload).eq('id', id).select(accountColumns).maybeSingle();
    if (error) throw accountError(error);
    if (!data) throw new Error('That verifier account no longer exists.');
    return toAccount(data as AccountRow);
  },

  /** Also signs the account out everywhere and lifts a lockout. */
  async setPassword(id: string, password: string): Promise<void> {
    await refreshAuthSession();
    const { error } = await supabase.rpc('set_verifier_password', { p_id: id, p_password: password });
    if (error) throw accountError(error);
  },

  /** Ends every open session (a lost phone) without changing the password. */
  async signOut(id: string): Promise<number> {
    await refreshAuthSession();
    const { data, error } = await supabase.rpc('sign_out_verifier', { p_id: id });
    if (error) throw accountError(error);
    return typeof data === 'number' ? data : 0;
  },

  async remove(id: string): Promise<void> {
    await refreshAuthSession();
    const { error, count } = await supabase.from('verifier_accounts').delete({ count: 'exact' }).eq('id', id);
    if (error) throw accountError(error);
    if (count === 0) throw new Error('That verifier account no longer exists.');
  },
};

/** A readable random password for handing to security staff: no 0/O, 1/l/I confusion. */
export function generateVerifierPassword(length = 12): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}
