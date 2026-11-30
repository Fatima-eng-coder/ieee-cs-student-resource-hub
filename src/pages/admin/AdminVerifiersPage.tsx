import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Pencil,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import AdminTopbar from '@/components/admin/AdminTopbar';
import AdminTable, { type AdminTableColumn } from '@/components/admin/AdminTable';
import AdminEditDrawer from '@/components/admin/AdminEditDrawer';
import { AdminField, AdminInput } from '@/components/admin/AdminField';
import ConfirmModal from '@/components/ui/ConfirmModal';
import EmptyState from '@/components/ui/EmptyState';
import CopyButton from '@/components/verifiers/CopyButton';
import VerifierEventsPicker from '@/components/verifiers/VerifierEventsPicker';
import VerifierHandoverCard from '@/components/verifiers/VerifierHandoverCard';
import VerifierPasswordField from '@/components/verifiers/VerifierPasswordField';
import {
  accountName,
  accountStatus,
  DISPLAY_NAME_MAX,
  eventsText,
  formatClock,
  formatDateTime,
  GATE_URL,
  lastSignInLabel,
  passwordProblem,
  summarizeEvents,
  USERNAME_MAX,
  USERNAME_RULE,
  usernameProblem,
  type AccountStatusKind,
  type EventsScope,
  type EventsSummary,
  type HandoverDetails,
} from '@/components/verifiers/verifierFormat';
import { adminAuthService } from '@/services/adminAuthService';
import { formsService } from '@/services/formsService';
import { generateVerifierPassword, verifierAccountsService } from '@/services/verifierService';
import { CONTENT_MANAGER_ROLE_NAMES, type FormDef, type VerifierAccount } from '@/types';

/**
 * Gate verifier accounts: the logins the security team uses on /verifier.
 *
 * These are deliberately not portal accounts. A Supabase login for somebody else can only be
 * made with the service key, and a portal login would let the person at the door wander into
 * registrations and email addresses. So a manager makes a username and password here, the
 * database keeps only a bcrypt hash, and the gate signs in with them through its own functions.
 *
 * The consequence that shapes this page: a password exists in plain text exactly once, in this
 * browser, between "Create" and closing the hand-over card. Everything about that card -- the
 * warning, Copy all, the reset path -- follows from there being no way to look it up later.
 */

const quietButton =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 disabled:cursor-not-allowed disabled:opacity-50';
const dangerButton =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-rose-300 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-50';
const primaryButton =
  'flex items-center justify-center gap-2 rounded-xl bg-ieee-orange px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-ieee-orange-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-70';
const panelShadow = 'shadow-[0_8px_30px_rgba(10,10,12,0.06)]';

type Panel =
  | { kind: 'create' }
  | { kind: 'edit'; account: VerifierAccount }
  | { kind: 'reset'; account: VerifierAccount }
  | { kind: 'handover'; reason: 'created' | 'reset'; details: HandoverDetails };

interface Draft {
  displayName: string;
  username: string;
  password: string;
  scope: EventsScope;
  formIds: string[];
  isActive: boolean;
}

const emptyDraft: Draft = { displayName: '', username: '', password: '', scope: 'all', formIds: [], isActive: true };

/** What happened to one account, said on that account's own row rather than at the top of the page. */
interface RowNote {
  id: string;
  tone: 'ok' | 'error';
  text: string;
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The time, ticking every 30 seconds.
 *
 * A lockout lasts ten minutes and nothing tells the page when it ends, so without this a badge
 * would keep saying "Locked" long after the account works again -- and a manager would reset a
 * password that did not need resetting.
 */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const LOCK_EXPLAINED = 'Too many wrong passwords. It unlocks by itself, or reset the password to unlock it now.';

const badgeStyle: Record<AccountStatusKind, string> = {
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  off: 'bg-slate-100 text-slate-600 ring-slate-200',
  locked: 'bg-amber-50 text-amber-800 ring-amber-200',
};

const badgeIcon: Record<AccountStatusKind, typeof ShieldCheck> = {
  active: ShieldCheck,
  off: PowerOff,
  locked: Lock,
};

function StatusBadge({ account, now }: { account: VerifierAccount; now: number }) {
  const status = accountStatus(account, now);
  const Glyph = badgeIcon[status.kind];
  return (
    <span
      title={status.kind === 'locked' ? LOCK_EXPLAINED : undefined}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${badgeStyle[status.kind]}`}
    >
      <Glyph className="h-3 w-3" aria-hidden="true" />
      {status.label}
    </span>
  );
}

/**
 * The account's events, as chips.
 *
 * An account whose every chosen form has since been deleted is called out in words: it signs in
 * fine and then has nothing to scan for, which at the door looks exactly like a broken phone.
 */
function EventsList({ summary }: { summary: EventsSummary }) {
  if (summary.all) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-slate-700">
        <Ticket className="h-3.5 w-3.5 shrink-0 text-ieee-orange" aria-hidden="true" /> All events with tickets
      </span>
    );
  }
  if (!summary.known) return <span className="text-sm text-slate-600">{eventsText(summary)}</span>;
  if (summary.titles.length === 0) {
    return (
      <span className="inline-flex items-start gap-1.5 text-xs font-medium text-amber-800">
        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Its events were all deleted, so it cannot check anyone in. Edit it to pick new ones.
      </span>
    );
  }

  const shown = summary.titles.slice(0, 3);
  const more = summary.titles.length - shown.length;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={eventsText(summary)}>
      {shown.map((title, index) => (
        <li
          key={`${title}-${index}`}
          title={title}
          className="max-w-full truncate rounded-full bg-cream px-2.5 py-0.5 text-xs font-medium text-slate-700"
        >
          {title}
        </li>
      ))}
      {more > 0 && (
        <li title={summary.titles.slice(3).join(', ')} className="rounded-full bg-cream px-2.5 py-0.5 text-xs text-slate-500">
          +{more} more
        </li>
      )}
      {summary.removed > 0 && (
        <li className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs italic text-slate-500">
          +{plural(summary.removed, 'deleted form', 'deleted forms')}
        </li>
      )}
    </ul>
  );
}

function LastSignIn({ iso, now, small = false }: { iso: string | null; now: number; small?: boolean }) {
  const label = lastSignInLabel(iso, now);
  const size = small ? 'text-xs' : 'text-sm';
  if (!iso) return <span className={`${size} italic text-slate-400`}>{label}</span>;
  return (
    <time dateTime={iso} title={formatDateTime(iso)} className={`${size} whitespace-nowrap text-slate-600`}>
      {label}
    </time>
  );
}

export default function AdminVerifiersPage() {
  const canManage = adminAuthService.canManageContent();
  const now = useNow();
  const usernameId = useId();

  // Null until the list has actually been read, so a failed read is never shown as "no accounts".
  const [accounts, setAccounts] = useState<VerifierAccount[] | null>(null);
  const [loading, setLoading] = useState(canManage);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [forms, setForms] = useState<FormDef[] | null>(null);
  const [formsLoading, setFormsLoading] = useState(canManage);
  const [formsError, setFormsError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowNote, setRowNote] = useState<RowNote | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: 'signout' | 'toggle' } | null>(null);

  const [panel, setPanel] = useState<Panel | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  /**
   * Kept apart from `error`, which renders in the page body -- behind the drawer's backdrop. A
   * save refused while the drawer is open has to be said inside it.
   */
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [deleting, setDeleting] = useState<VerifierAccount | null>(null);
  // Whether the password on the hand-over card has been copied, and the "close anyway?" check.
  const [handoverCopied, setHandoverCopied] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setAccounts(await verifierAccountsService.list());
    } catch (err) {
      // The list already on screen is kept: it is a little stale, not wrong, and blanking it
      // because a refresh failed would hide every account behind one network blip.
      setLoadError(errorText(err, 'The verifier accounts could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadForms = useCallback(async () => {
    setFormsLoading(true);
    setFormsError(null);
    try {
      setForms(await formsService.list());
    } catch (err) {
      setFormsError(errorText(err, 'The forms could not be loaded, so events cannot be named or picked.'));
    } finally {
      setFormsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canManage) return;
    void loadAccounts();
    void loadForms();
  }, [canManage, loadAccounts, loadForms]);

  const formsById = useMemo(() => (forms ? new Map(forms.map((form) => [form.id, form])) : null), [forms]);
  const takenUsernames = useMemo(() => new Set(accounts?.map((account) => account.username) ?? []), [accounts]);

  const summaryFor = (account: Pick<VerifierAccount, 'formIds'>) => summarizeEvents(account.formIds, formsById);

  const handoverFor = (account: VerifierAccount, password: string): HandoverDetails => ({
    displayName: account.displayName.trim(),
    username: account.username,
    password,
    events: eventsText(summaryFor(account)),
  });

  const replaceAccount = (updated: VerifierAccount) =>
    setAccounts((list) => list?.map((account) => (account.id === updated.id ? updated : account)) ?? list);

  const clearMessages = () => {
    setNotice(null);
    setError(null);
    setRowNote(null);
  };

  // --- Drawers --------------------------------------------------------------------------------

  const openCreate = () => {
    clearMessages();
    setDraft({ ...emptyDraft, password: generateVerifierPassword() });
    setFormError(null);
    setPanel({ kind: 'create' });
  };

  const openEdit = (account: VerifierAccount) => {
    clearMessages();
    setDraft({
      ...emptyDraft,
      displayName: account.displayName,
      username: account.username,
      scope: account.formIds && account.formIds.length > 0 ? 'some' : 'all',
      formIds: account.formIds ?? [],
      isActive: account.isActive,
    });
    setFormError(null);
    setPanel({ kind: 'edit', account });
  };

  const openReset = (account: VerifierAccount) => {
    clearMessages();
    setDraft({ ...emptyDraft, username: account.username, password: generateVerifierPassword() });
    setFormError(null);
    setPanel({ kind: 'reset', account });
  };

  /**
   * Closing also forgets the draft, password included: once the hand-over card is gone the
   * password should not be sitting in memory for the next drawer to show by accident.
   * Not while saving, though -- a create or reset that lands after the drawer closed would have
   * nowhere to show the only copy of its password.
   *
   * The hand-over card asks first when its password was never copied. One stray click on the
   * backdrop would otherwise throw away the only copy, and the fix -- a reset -- also signs out
   * whoever had already started using it.
   */
  const closePanel = (force = false) => {
    if (saving) return;
    if (panel?.kind === 'handover' && !handoverCopied && !force) {
      setConfirmDiscard(true);
      return;
    }
    setPanel(null);
    setConfirmReset(false);
    setConfirmDiscard(false);
    setHandoverCopied(false);
    setDraft(emptyDraft);
    setFormError(null);
  };

  const showHandover = (reason: 'created' | 'reset', account: VerifierAccount, password: string) => {
    setHandoverCopied(false);
    setConfirmDiscard(false);
    setPanel({ kind: 'handover', reason, details: handoverFor(account, password) });
  };

  const usernameIssue =
    panel?.kind === 'create'
      ? (usernameProblem(draft.username) ??
        (takenUsernames.has(draft.username) ? 'Another verifier already uses this username.' : null))
      : null;

  /**
   * The events to save, or why they cannot be saved.
   *
   * An empty list is refused here rather than passed on, because the service and the database
   * both read an empty list as "every event". Unticking the last box would otherwise widen an
   * account to every door instead of narrowing it to none.
   *
   * Deleted forms are dropped when the forms list is in hand -- they can never match a ticket,
   * and a list made only of them would look like a choice while checking nobody in. When the
   * list could not be read, the saved ids are kept exactly as they were.
   */
  const chosenEvents = (): { ids: string[] | null; problem: string | null } => {
    if (draft.scope === 'all') return { ids: null, problem: null };
    const ids = formsById ? draft.formIds.filter((id) => formsById.has(id)) : draft.formIds;
    if (ids.length === 0) {
      return { ids, problem: 'Tick at least one event, or choose "All events that issue tickets".' };
    }
    return { ids, problem: null };
  };

  const submitCreate = async () => {
    const displayName = draft.displayName.trim();
    const username = draft.username.trim();
    const events = chosenEvents();
    const passwordIssue = passwordProblem(draft.password);

    if (!displayName) {
      setFormError('Give the account a name, such as "Main gate — Ali". The attendance list uses it to say who checked people in.');
      return;
    }
    if (!username) {
      setFormError('Choose a username for them to sign in with.');
      return;
    }
    if (usernameIssue) {
      setFormError(`Check the username: ${usernameIssue}`);
      return;
    }
    if (passwordIssue) {
      setFormError(`Check the password: ${passwordIssue}`);
      return;
    }
    if (events.problem) {
      setFormError(events.problem);
      return;
    }

    const password = draft.password;
    setSaving(true);
    setFormError(null);
    try {
      const created = await verifierAccountsService.create({ username, displayName, password, formIds: events.ids });
      setAccounts((list) => [...(list ?? []), created]);
      showHandover('created', created, password);
    } catch (err) {
      setFormError(errorText(err, 'The verifier account could not be created. Please try again.'));
      // create() inserts and then reads the new row back. If only the read failed, the account
      // exists and trying again would say the username is taken; reloading puts it in the list,
      // where it can be given a new password instead.
      void loadAccounts();
    } finally {
      setSaving(false);
    }
  };

  const submitEdit = async (account: VerifierAccount) => {
    const displayName = draft.displayName.trim();
    const events = chosenEvents();
    if (!displayName) {
      setFormError('Give the account a name, such as "Main gate — Ali".');
      return;
    }
    if (events.problem) {
      setFormError(events.problem);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const updated = await verifierAccountsService.update(account.id, {
        displayName,
        formIds: events.ids,
        isActive: draft.isActive,
      });
      replaceAccount(updated);
      setPanel(null);
      setDraft(emptyDraft);
      setRowNote({
        id: updated.id,
        tone: 'ok',
        text:
          account.isActive && !updated.isActive
            ? 'Saved. It is switched off and has been signed out on every phone.'
            : 'Saved. The gate uses the new settings from the next scan.',
      });
    } catch (err) {
      setFormError(errorText(err, 'The changes could not be saved. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const requestReset = () => {
    const issue = passwordProblem(draft.password);
    if (issue) {
      setFormError(`Check the password: ${issue}`);
      return;
    }
    setFormError(null);
    setConfirmReset(true);
  };

  const submitReset = async () => {
    if (panel?.kind !== 'reset' || saving) return;
    const { account } = panel;
    const password = draft.password;
    setSaving(true);
    try {
      await verifierAccountsService.setPassword(account.id, password);
      // set_verifier_password() also clears the lockout; mirror that rather than re-reading.
      replaceAccount({ ...account, lockedUntil: null });
      showHandover('reset', account, password);
    } catch (err) {
      setFormError(errorText(err, 'The password could not be changed. Please try again.'));
    } finally {
      setSaving(false);
      setConfirmReset(false);
    }
  };

  // --- Row actions ----------------------------------------------------------------------------

  const signOutEverywhere = async (account: VerifierAccount) => {
    clearMessages();
    setBusy({ id: account.id, action: 'signout' });
    try {
      const count = await verifierAccountsService.signOut(account.id);
      setRowNote({
        id: account.id,
        tone: 'ok',
        text:
          count === 0
            ? 'It was not signed in on any device.'
            : `Signed out of ${plural(count, 'device', 'devices')}. The password still works for signing back in.`,
      });
    } catch (err) {
      setRowNote({ id: account.id, tone: 'error', text: errorText(err, 'Could not sign it out. Please try again.') });
    } finally {
      setBusy(null);
    }
  };

  const toggleActive = async (account: VerifierAccount) => {
    clearMessages();
    setBusy({ id: account.id, action: 'toggle' });
    try {
      const updated = await verifierAccountsService.update(account.id, { isActive: !account.isActive });
      replaceAccount(updated);
      setRowNote({
        id: account.id,
        tone: 'ok',
        text: updated.isActive
          ? 'Switched on. It can sign in at the gate again.'
          : 'Switched off. Every phone using it has been signed out.',
      });
    } catch (err) {
      setRowNote({ id: account.id, tone: 'error', text: errorText(err, 'Could not change it. Please try again.') });
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting || saving) return;
    const account = deleting;
    setSaving(true);
    clearMessages();
    try {
      await verifierAccountsService.remove(account.id);
      setAccounts((list) => list?.filter((item) => item.id !== account.id) ?? list);
      setNotice(`Deleted ${accountName(account)}. That username no longer signs in.`);
    } catch (err) {
      setError(errorText(err, 'The account could not be deleted. Please try again.'));
    } finally {
      setSaving(false);
      setDeleting(null);
    }
  };

  // --- Pieces shared by the table and the cards ------------------------------------------------

  /*
   * Plain render functions, not components declared in here: a component defined inside the
   * page is a new type on every render, so React would throw these buttons away and build new
   * ones on every re-render -- including the clock tick every 30 seconds -- and whoever was
   * tabbing through the list would find their keyboard focus gone.
   */
  const renderActions = (account: VerifierAccount, align: 'start' | 'end') => {
    const name = accountName(account);
    const rowBusy = busy?.id === account.id;
    // Every row waits while one action runs: `busy` holds a single action, and a second one
    // finishing first would clear the spinner of the one still running.
    const anyBusy = busy !== null;
    const spinner = <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />;
    return (
      <div className={`flex flex-wrap gap-1.5 ${align === 'end' ? 'justify-end' : ''}`}>
        <button
          type="button"
          className={quietButton}
          disabled={anyBusy}
          onClick={() => openEdit(account)}
          aria-label={`Edit ${name}`}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
        </button>
        <button
          type="button"
          className={quietButton}
          disabled={anyBusy}
          onClick={() => openReset(account)}
          aria-label={`Reset password for ${name}`}
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Reset password
        </button>
        <button
          type="button"
          className={quietButton}
          disabled={anyBusy}
          onClick={() => void toggleActive(account)}
          aria-label={`${account.isActive ? 'Switch off' : 'Switch on'} ${name}`}
        >
          {rowBusy && busy?.action === 'toggle' ? (
            spinner
          ) : account.isActive ? (
            <PowerOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Power className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {account.isActive ? 'Switch off' : 'Switch on'}
        </button>
        {/* A switched-off account has no sessions left -- switching off ended them -- so the
            button could only ever report "0 devices". */}
        {account.isActive && (
          <button
            type="button"
            className={quietButton}
            disabled={anyBusy}
            onClick={() => void signOutEverywhere(account)}
            aria-label={`Sign ${name} out everywhere`}
          >
            {rowBusy && busy?.action === 'signout' ? spinner : <LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
            Sign out everywhere
          </button>
        )}
        <button
          type="button"
          className={dangerButton}
          disabled={anyBusy}
          onClick={() => {
            clearMessages();
            setDeleting(account);
          }}
          aria-label={`Delete ${name}`}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
        </button>
      </div>
    );
  };

  /*
   * The result of a row action, on that row. On a phone the list can be a long scroll below the
   * explainer, and a "Signed out of 2 devices" banner at the top of the page would land where
   * nobody is looking.
   */
  const renderRowNote = (account: VerifierAccount) => {
    if (rowNote?.id !== account.id) return null;
    return (
      <p
        role={rowNote.tone === 'error' ? 'alert' : 'status'}
        className={`rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
          rowNote.tone === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
        }`}
      >
        {rowNote.text}
      </p>
    );
  };

  /*
   * Four columns rather than five: last sign-in sits under the status, because together they
   * answer one question -- can this login be used, and is it being used -- and the table has to
   * fit beside the portal sidebar without scrolling sideways.
   */
  const columns: AdminTableColumn<VerifierAccount>[] = [
    {
      key: 'account',
      header: 'Account',
      sortValue: (account) => accountName(account).toLowerCase(),
      render: (account) => (
        <div className="min-w-[8rem] max-w-[11rem] whitespace-normal">
          <p className="break-words font-medium text-slate-900">{accountName(account)}</p>
          <p className="break-all font-mono text-xs text-slate-500">{account.username}</p>
        </div>
      ),
    },
    {
      key: 'events',
      header: 'Events',
      render: (account) => (
        <div className="max-w-[12rem] whitespace-normal">
          <EventsList summary={summaryFor(account)} />
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortValue: (account) => accountStatus(account, now).kind,
      render: (account) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge account={account} now={now} />
          <span className="whitespace-nowrap text-xs text-slate-500">
            Last sign-in: <LastSignIn iso={account.lastLoginAt} now={now} small />
          </span>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (account) => (
        <div className="ml-auto flex max-w-[20rem] flex-col items-end gap-2">
          {renderActions(account, 'end')}
          {renderRowNote(account)}
        </div>
      ),
    },
  ];

  // --- No access ------------------------------------------------------------------------------

  if (!canManage) {
    return (
      <div>
        <AdminTopbar title="Gate Verifiers" subtitle="Logins for the team checking tickets at the door" />
        <div className="p-4 sm:p-6">
          <div
            className={`flex flex-col items-center justify-center rounded-2xl border border-black/5 bg-white px-6 py-16 text-center ${panelShadow}`}
          >
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">You do not have access</h3>
            <p className="mt-1 max-w-md text-sm text-slate-500">
              Gate logins decide who can let people into an event, so only {CONTENT_MANAGER_ROLE_NAMES} can create or
              change them. Ask one of them if the door team needs a login.
            </p>
            <p className="mt-4 max-w-md text-xs text-slate-400">
              Been given a gate login yourself? Sign in at{' '}
              <a
                href={GATE_URL}
                target="_blank"
                rel="noreferrer"
                className="break-all font-semibold text-ieee-orange hover:underline focus-visible:underline focus-visible:outline-none"
              >
                {GATE_URL.replace(/^https?:\/\//, '')}
              </a>
              .
            </p>
          </div>
        </div>
      </div>
    );
  }

  // --- The page -------------------------------------------------------------------------------

  const activeCount = accounts?.filter((account) => account.isActive).length ?? 0;
  const editing = panel?.kind === 'edit' ? panel.account : null;
  const resetting = panel?.kind === 'reset' ? panel.account : null;
  const editingLocked = editing ? accountStatus(editing, now).kind === 'locked' : false;
  const resettingLocked = resetting ? accountStatus(resetting, now).kind === 'locked' : false;

  const drawerTitle =
    panel?.kind === 'create'
      ? 'New gate verifier'
      : panel?.kind === 'edit'
        ? `Edit ${accountName(panel.account)}`
        : panel?.kind === 'reset'
          ? 'Reset password'
          : 'Hand these over';
  const drawerSubtitle =
    panel?.kind === 'create'
      ? 'A login for the gate link only. It cannot open the portal.'
      : panel?.kind === 'edit'
        ? 'The gate checks these settings on every scan.'
        : panel?.kind === 'reset'
          ? `For ${accountName(panel.account)}`
          : 'Shown once. Copy them before you close this.';

  const drawerFooter =
    panel?.kind === 'handover' ? (
      <button type="button" onClick={() => closePanel()} className={`${primaryButton} w-full`}>
        Done
      </button>
    ) : panel?.kind === 'create' ? (
      <button type="button" onClick={() => void submitCreate()} disabled={saving} className={`${primaryButton} w-full`}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        Create verifier
      </button>
    ) : editing ? (
      <button type="button" onClick={() => void submitEdit(editing)} disabled={saving} className={`${primaryButton} w-full`}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        Save changes
      </button>
    ) : resetting ? (
      <button type="button" onClick={requestReset} disabled={saving} className={`${primaryButton} w-full`}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        <KeyRound className="h-4 w-4" aria-hidden="true" /> Reset password
      </button>
    ) : undefined;

  const formAlert = formError && (
    <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
      {formError}
    </div>
  );

  const eventsPicker = (
    <VerifierEventsPicker
      scope={draft.scope}
      selected={draft.formIds}
      forms={forms}
      formsLoading={formsLoading}
      formsError={formsError}
      onRetry={() => void loadForms()}
      onChange={({ scope, selected }) => setDraft((current) => ({ ...current, scope, formIds: selected }))}
    />
  );

  const nameField = (
    <AdminField
      label="Name"
      required
      hint="Who or where it is for. The attendance list shows it next to everyone they check in."
    >
      <AdminInput
        value={draft.displayName}
        maxLength={DISPLAY_NAME_MAX}
        autoComplete="off"
        placeholder="e.g. Main gate — Ali"
        onChange={(e) => setDraft((current) => ({ ...current, displayName: e.target.value }))}
      />
    </AdminField>
  );

  return (
    <div>
      <AdminTopbar
        title="Gate Verifiers"
        subtitle="Logins for the team checking tickets at the door"
        action={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void loadAccounts();
                void loadForms();
              }}
              disabled={loading}
              title="Refresh the list"
              aria-label="Refresh the list"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-black/5 bg-white text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button type="button" onClick={openCreate} className={primaryButton} aria-label="New verifier">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className="sm:hidden">New</span>
              <span className="hidden sm:inline">New verifier</span>
            </button>
          </div>
        }
      />

      <div className="p-4 sm:p-6">
        {/* What this page is for, and the one link everybody here is going to need. */}
        <section aria-labelledby="gate-explainer-title" className={`mb-6 overflow-hidden rounded-2xl border border-black/5 bg-white ${panelShadow}`}>
          <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:p-5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-ieee-orange/10 text-ieee-orange">
              <ScanLine className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id="gate-explainer-title" className="font-display text-base font-bold text-slate-900">
                What is a gate verifier?
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                A simple login for the people checking tickets at the door. They open the gate link on their phone, sign
                in, and scan each ticket&apos;s QR code to let someone in, mark them absent, or fix a mistake.
              </p>
              <ul className="mt-3 grid gap-3 text-sm text-slate-600 md:grid-cols-3">
                <li className="flex gap-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  <span>
                    <span className="font-semibold text-slate-800">Not a portal login.</span> It cannot open this portal.
                    The only thing it can change is whether someone is checked in.
                  </span>
                </li>
                <li className="flex gap-2">
                  <Ticket className="mt-0.5 h-4 w-4 shrink-0 text-ieee-orange" aria-hidden="true" />
                  <span>
                    <span className="font-semibold text-slate-800">Tickets only.</span> At the door it shows the name and
                    photo on a ticket, never emails or other answers.
                  </span>
                </li>
                <li className="flex gap-2">
                  <Power className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                  <span>
                    <span className="font-semibold text-slate-800">Easy to stop.</span> Switch it off after the event and
                    every phone using it is signed out at once.
                  </span>
                </li>
              </ul>
            </div>
          </div>
          <div className="flex flex-col gap-2 border-t border-black/5 bg-cream/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-wide text-slate-400">Gate link</p>
              <p className="select-all break-all font-mono text-sm font-semibold text-slate-900">{GATE_URL}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <CopyButton text={GATE_URL} what="the gate link" label="Copy link" />
              <a href={GATE_URL} target="_blank" rel="noreferrer" className={quietButton}>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Open
                <span className="sr-only"> the gate page in a new tab</span>
              </a>
            </div>
          </div>
        </section>

        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">Verifier accounts</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {accounts === null
                ? loading
                  ? 'Loading…'
                  : 'Not loaded yet.'
                : accounts.length === 0
                  ? 'None yet.'
                  : `${plural(accounts.length, 'account', 'accounts')}, ${activeCount} switched on.`}
            </p>
          </div>
        </div>

        {/* Said here, just above the list it is about, rather than at the top of a long page. */}
        {(notice || error || (loadError && accounts !== null)) && (
          <div className="mb-4 flex flex-col gap-2">
            {notice && (
              <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">
                {notice}
              </div>
            )}
            {error && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
                {error}
              </div>
            )}
            {loadError && accounts !== null && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
                {loadError} The list below may be out of date.
              </div>
            )}
          </div>
        )}

        {accounts === null ? (
          loading ? (
            <div className="h-64 animate-pulse rounded-2xl border border-black/5 bg-white" aria-hidden="true" />
          ) : (
            <div className={`rounded-2xl border border-black/5 bg-white px-6 py-14 text-center ${panelShadow}`}>
              <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
                <ShieldAlert className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="font-display text-base font-bold text-slate-700">The accounts could not be loaded</h3>
              <p role="alert" className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                {loadError ?? 'Something went wrong while reading them.'}
              </p>
              <button type="button" onClick={() => void loadAccounts()} className={`${primaryButton} mx-auto mt-4`}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Try again
              </button>
            </div>
          )
        ) : accounts.length === 0 ? (
          <EmptyState
            icon="scan"
            title="No verifier accounts yet"
            description="Make one for each person or gate checking tickets. They sign in at the gate link above."
            action={
              <button type="button" onClick={openCreate} className={primaryButton}>
                <Plus className="h-4 w-4" aria-hidden="true" /> New verifier
              </button>
            }
          />
        ) : (
          <>
            {/* Phones, tablets and narrow laptops: one card per account, every action in reach. */}
            <ul className="grid gap-3 md:grid-cols-2 xl:hidden">
              {accounts.map((account) => {
                const locked = accountStatus(account, now).kind === 'locked';
                return (
                  <li
                    key={account.id}
                    className={`flex flex-col gap-3 rounded-2xl border border-black/5 bg-white p-4 ${panelShadow}`}
                  >
                    <div className="flex flex-col items-start gap-2">
                      <div className="min-w-0 max-w-full">
                        <h3 className="break-words font-display text-base font-bold text-slate-900">
                          {accountName(account)}
                        </h3>
                        <p className="break-all font-mono text-xs text-slate-500">{account.username}</p>
                      </div>
                      <StatusBadge account={account} now={now} />
                      {locked && <p className="text-xs text-amber-800">{LOCK_EXPLAINED}</p>}
                    </div>
                    <dl className="grid gap-2.5">
                      <div>
                        <dt className="mb-1 font-mono text-[10px] uppercase tracking-wide text-slate-400">Events</dt>
                        <dd>
                          <EventsList summary={summaryFor(account)} />
                        </dd>
                      </div>
                      <div>
                        <dt className="mb-0.5 font-mono text-[10px] uppercase tracking-wide text-slate-400">
                          Last sign-in
                        </dt>
                        <dd>
                          <LastSignIn iso={account.lastLoginAt} now={now} />
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-auto flex flex-col gap-2 border-t border-black/5 pt-3">
                      {renderActions(account, 'start')}
                      {renderRowNote(account)}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="hidden xl:block">
              <AdminTable columns={columns} rows={accounts} rowKey={(account) => account.id} pageSize={25} />
            </div>
          </>
        )}
      </div>

      <AdminEditDrawer open={!!panel} title={drawerTitle} subtitle={drawerSubtitle} onClose={() => closePanel()} footer={drawerFooter}>
        {panel?.kind === 'create' && (
          <div className="flex flex-col gap-5">
            {formAlert}
            {nameField}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={usernameId} className="text-sm font-semibold text-slate-700">
                Username<span className="ml-0.5 text-ieee-orange">*</span>
              </label>
              <AdminInput
                id={usernameId}
                value={draft.username}
                // Lower-cased as it is typed: sign-in lower-cases too, so "Ali" and "ali" are the
                // same login, and showing anything else would hand over a username that looks
                // different from the one that works.
                onChange={(e) => setDraft((current) => ({ ...current, username: e.target.value.toLowerCase() }))}
                maxLength={USERNAME_MAX}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="e.g. main-gate-ali"
                aria-invalid={Boolean(usernameIssue)}
                aria-describedby={`${usernameId}-hint`}
                className={`font-mono ${usernameIssue ? 'border-rose-300 focus:border-rose-400 focus:ring-rose-200' : ''}`}
              />
              <p
                id={`${usernameId}-hint`}
                aria-live="polite"
                className={`text-xs ${usernameIssue ? 'text-rose-600' : draft.username ? 'text-emerald-700' : 'text-slate-400'}`}
              >
                {usernameIssue ??
                  (draft.username
                    ? 'Looks good. Usernames cannot be changed later.'
                    : `${USERNAME_RULE} It cannot be changed later.`)}
              </p>
            </div>

            <VerifierPasswordField
              value={draft.password}
              onChange={(password) => setDraft((current) => ({ ...current, password }))}
              initiallyShown
            />

            {eventsPicker}
          </div>
        )}

        {editing && (
          <div className="flex flex-col gap-5">
            {formAlert}

            <div className="rounded-xl border border-black/5 bg-white px-4 py-3">
              <p className="font-mono text-[10px] uppercase tracking-wide text-slate-400">Username</p>
              <p className="break-all font-mono text-sm font-semibold text-slate-900">{editing.username}</p>
              <p className="mt-1 text-xs text-slate-400">
                Usernames cannot be changed. For a different one, make a new account and delete this one.
              </p>
            </div>

            {editingLocked && editing.lockedUntil && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                <p>
                  Locked until {formatClock(editing.lockedUntil)} after too many wrong passwords. It unlocks by itself,
                  or reset the password to unlock it now.
                </p>
              </div>
            )}

            {nameField}
            {eventsPicker}

            {/* The consequence, not just the flag: switching off is also "sign out every phone". */}
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition focus-within:ring-2 focus-within:ring-ieee-orange/30 ${
                draft.isActive ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'
              }`}
            >
              <input
                type="checkbox"
                checked={draft.isActive}
                onChange={(e) => setDraft((current) => ({ ...current, isActive: e.target.checked }))}
                className="mt-0.5 h-4 w-4 shrink-0 accent-ieee-orange"
              />
              <span>
                <span className="block text-sm font-semibold text-slate-800">Switched on</span>
                <span className="block text-xs text-slate-600">
                  {draft.isActive
                    ? 'This login works at the gate.'
                    : editing.isActive
                      ? 'Saving switches it off and signs it out on every phone straight away.'
                      : 'Switched off. Nobody can sign in with it until it is switched back on.'}
                </span>
              </span>
            </label>
          </div>
        )}

        {resetting && (
          <div className="flex flex-col gap-5">
            {formAlert}
            <p className="text-sm text-slate-600">
              Set a new password for <span className="font-semibold text-slate-900">{accountName(resetting)}</span>{' '}
              <span className="break-all font-mono text-xs text-slate-500">({resetting.username})</span>. The old one stops
              working as soon as you confirm.
            </p>

            <VerifierPasswordField
              label="New password"
              value={draft.password}
              onChange={(password) => setDraft((current) => ({ ...current, password }))}
              initiallyShown
            />

            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <LogOut className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
              <p>
                Resetting signs this account out on every phone straight away
                {resettingLocked ? ' and lifts the lock' : ''}. Whoever is using it will need the new password to sign
                back in.
              </p>
            </div>
          </div>
        )}

        {panel?.kind === 'handover' && (
          <VerifierHandoverCard
            details={panel.details}
            reason={panel.reason}
            onPasswordCopied={() => setHandoverCopied(true)}
          />
        )}
      </AdminEditDrawer>

      <ConfirmModal
        open={confirmReset && !!resetting}
        title={resetting ? `Reset the password for ${accountName(resetting)}?` : 'Reset the password?'}
        description="They will be signed out on every phone straight away and need the new password to sign back in."
        confirmLabel={saving ? 'Resetting…' : 'Reset password'}
        onCancel={() => {
          if (!saving) setConfirmReset(false);
        }}
        onConfirm={() => void submitReset()}
      />

      <ConfirmModal
        open={confirmDiscard && panel?.kind === 'handover'}
        title="Close without copying the password?"
        description="It will not be shown again. If nobody has written it down, you will have to reset it, which also signs out anyone already using it."
        confirmLabel="Close anyway"
        cancelLabel="Go back"
        danger
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => closePanel(true)}
      />

      <ConfirmModal
        open={!!deleting}
        title={deleting ? `Delete ${accountName(deleting)}?` : 'Delete this account?'}
        description="The username stops working and any phone using it is signed out. People it already checked in stay checked in, but the attendance history will no longer say who let them in. To keep that, switch the account off instead."
        confirmLabel={saving ? 'Deleting…' : 'Delete'}
        danger
        onCancel={() => {
          if (!saving) setDeleting(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
