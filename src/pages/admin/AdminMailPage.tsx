import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import { FileText, Inbox, Palette, RefreshCw, ShieldAlert } from 'lucide-react';
import AdminTopbar from '@/components/admin/AdminTopbar';
import BrandingForm from '@/components/mail/BrandingForm';
import ConnectionCard from '@/components/mail/ConnectionCard';
import OutboxPanel from '@/components/mail/OutboxPanel';
import TemplateEditor from '@/components/mail/TemplateEditor';
import TemplateList from '@/components/mail/TemplateList';
import { Banner } from '@/components/mail/MailBits';
import { FALLBACK_SETTINGS, byName, cardClass, primaryButton } from '@/components/mail/mailUi';
import { adminAuthService } from '@/services/adminAuthService';
import { formsService } from '@/services/formsService';
import { mailService } from '@/services/mailService';
import {
  CONTENT_MANAGER_ROLE_NAMES,
  type FormDef,
  type MailConnection,
  type MailLogEntry,
  type MailSettings,
  type MailTemplate,
} from '@/types';

/**
 * Site email: whether it is connected, the templates, the society's branding, and the outbox.
 *
 * Split into tabs because the three are used at different times -- branding once, templates
 * before an event, the outbox on the day -- and as one long page the outbox, which is the part
 * someone opens in a hurry, ended up under two forms. The connection card stays above the tabs:
 * whether email works at all is the first thing every one of them depends on.
 *
 * The tab lives in the address (?tab=outbox), so the Tickets page or a message to a teammate can
 * link straight to the right one.
 */

type Tab = 'templates' | 'outbox' | 'branding';

const TABS: { id: Tab; label: string; icon: typeof FileText }[] = [
  { id: 'templates', label: 'Templates', icon: FileText },
  { id: 'outbox', label: 'Outbox', icon: Inbox },
  { id: 'branding', label: 'Branding', icon: Palette },
];

const parseTab = (value: string | null): Tab => (value === 'outbox' || value === 'branding' ? value : 'templates');

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

export default function AdminMailPage() {
  const canManage = adminAuthService.canManageContent();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));

  const [connection, setConnection] = useState<MailConnection | null>(null);
  const [checking, setChecking] = useState(false);

  const [settings, setSettings] = useState<MailSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  /** Null until read, and after a failed read, so an error is never shown as "no templates yet". */
  const [templates, setTemplates] = useState<MailTemplate[] | null>(null);
  const [templatesLoading, setTemplatesLoading] = useState(true);
  const [templatesError, setTemplatesError] = useState<string | null>(null);

  const [log, setLog] = useState<MailLogEntry[] | null>(null);
  const [logLoading, setLogLoading] = useState(true);
  const [logError, setLogError] = useState<string | null>(null);

  /** Only for saying which forms use a template; the page works without it. */
  const [forms, setForms] = useState<FormDef[] | null>(null);

  /**
   * The open editor. The key changes on every open, so a new editor starts clean, but stays the
   * same across saves: creating a template hands back its id, and the panel carries on as the
   * editor for it instead of closing and reopening under the admin.
   */
  const [editing, setEditing] = useState<{ key: number; template: MailTemplate | null } | null>(null);
  const editorCount = useRef(0);

  const [creatingStarters, setCreatingStarters] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  const checkConnection = useCallback(async () => {
    setChecking(true);
    try {
      setConnection(await mailService.connection());
    } finally {
      setChecking(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      setSettings(await mailService.getSettings());
    } catch (err) {
      setSettingsError(messageOf(err, 'The branding could not be read.'));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    setTemplatesError(null);
    try {
      setTemplates(await mailService.listTemplates());
    } catch (err) {
      setTemplates(null);
      setTemplatesError(messageOf(err, 'The templates could not be read.'));
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  const loadLog = useCallback(async () => {
    setLogLoading(true);
    setLogError(null);
    try {
      setLog(await mailService.listLog({ limit: 200 }));
    } catch (err) {
      setLog(null);
      setLogError(messageOf(err, 'The outbox could not be read.'));
    } finally {
      setLogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canManage) return;
    void checkConnection();
    void loadSettings();
    void loadTemplates();
    void loadLog();
    formsService
      .list()
      .then(setForms)
      .catch(() => {
        // Without the forms the cards just do not say where each template is used.
      });
  }, [canManage, checkConnection, loadSettings, loadTemplates, loadLog]);

  /** Which forms point at each template, for the cards and for the delete warning. */
  const usage = useMemo(() => {
    if (!forms) return null;
    const map = new Map<string, string[]>();
    const add = (templateId: string | null | undefined, title: string) => {
      if (!templateId) return;
      const titles = map.get(templateId) ?? [];
      if (!titles.includes(title)) titles.push(title);
      map.set(templateId, titles);
    };
    for (const form of forms) {
      add(form.confirmationTemplateId, form.title);
      add(form.ticketTemplateId, form.title);
    }
    return map;
  }, [forms]);

  const formTitles = useMemo(() => (forms ? new Map<string, string>(forms.map((form) => [form.id, form.title] as const)) : null), [forms]);

  /** Failed sends and waiting confirmations: the outbox rows that need somebody. */
  const needsAttention = useMemo(
    () => (log ?? []).filter((entry) => entry.status === 'failed' || (entry.status === 'queued' && entry.kind === 'confirmation')).length,
    [log]
  );

  if (!canManage) {
    return (
      <div>
        <AdminTopbar title="Email" subtitle="Templates, branding and everything the site sends" />
        <div className="p-4 sm:p-6">
          <div className={`${cardClass} flex flex-col items-center justify-center px-6 py-16 text-center`}>
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">You do not have access</h3>
            <p className="mt-1 max-w-md text-sm text-slate-500">
              The outbox lists the name and address of everyone the site has emailed, so only {CONTENT_MANAGER_ROLE_NAMES} can
              open this page.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const selectTab = (next: Tab, focus = false) => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === 'templates') params.delete('tab');
        else params.set('tab', next);
        return params;
      },
      { replace: true }
    );
    if (focus) tabRefs.current[next]?.focus();
  };

  // Arrow keys move between tabs, as they do in any other tab strip; Tab moves on into the panel.
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((item) => item.id === tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(TABS[next].id, true);
  };

  const openEditor = (template: MailTemplate | null) => {
    editorCount.current += 1;
    setNotice(null);
    setPageError(null);
    setEditing({ key: editorCount.current, template });
  };

  const handleSaved = (saved: MailTemplate) => {
    setTemplates((list) => [...(list ?? []).filter((item) => item.id !== saved.id), saved].sort(byName));
    setEditing((current) => (current ? { ...current, template: saved } : current));
  };

  const handleDeleted = (id: string) => {
    setTemplates((list) => (list ?? []).filter((item) => item.id !== id));
    setEditing(null);
    setNotice('Template deleted.');
  };

  const createStarters = async () => {
    setCreatingStarters(true);
    setPageError(null);
    setNotice(null);
    try {
      const created = await mailService.createDefaultTemplates();
      setTemplates((list) => [...(list ?? []), ...created].sort(byName));
      setNotice(`${created.length} starter templates added. Open one to change the wording, then send yourself a test.`);
    } catch (err) {
      setPageError(messageOf(err, 'The starter templates could not be created. Please try again.'));
      // One may have been made before the other failed; show what is really there.
      void loadTemplates();
    } finally {
      setCreatingStarters(false);
    }
  };

  const loadFailed = (title: string, error: string | null, onRetry: () => void, busy: boolean) => (
    <div className={`${cardClass} px-6 py-14 text-center`}>
      <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
        <ShieldAlert className="h-6 w-6" aria-hidden="true" />
      </span>
      <h3 className="font-display text-base font-bold text-slate-700">{title}</h3>
      <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{error ?? 'Please try again in a moment.'}</p>
      <button type="button" onClick={onRetry} disabled={busy} className={`${primaryButton} mt-4`}>
        <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" /> Try again
      </button>
    </div>
  );

  const editingUsedBy = editing?.template ? (usage ? usage.get(editing.template.id) ?? [] : null) : [];

  return (
    <div>
      {/* Everything under the template editor is out of reach while it is open, so keyboard focus
          cannot wander behind the panel and open a second template over unsaved work. */}
      <div inert={editing !== null}>
        <AdminTopbar title="Email" subtitle="Templates, branding and everything the site sends" />

        <div className="flex flex-col gap-5 p-4 sm:p-6">
          <ConnectionCard connection={connection} checking={checking} onCheck={() => void checkConnection()} />

          {pageError && <Banner tone="error">{pageError}</Banner>}
          {notice && <Banner tone="success">{notice}</Banner>}

          <div>
            <div
              role="tablist"
              aria-label="Email sections"
              onKeyDown={onTabKeyDown}
              className="flex w-full gap-1 overflow-x-auto rounded-xl border border-black/5 bg-white p-1 shadow-[0_8px_30px_rgba(10,10,12,0.06)] sm:inline-flex sm:w-auto"
            >
              {TABS.map(({ id, label, icon: TabIcon }) => {
                const active = tab === id;
                return (
                  <button
                    key={id}
                    ref={(element) => {
                      tabRefs.current[id] = element;
                    }}
                    id={`mail-tab-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={active ? 'mail-tabpanel' : undefined}
                    tabIndex={active ? 0 : -1}
                    onClick={() => selectTab(id)}
                    className={`flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange sm:flex-none sm:px-4 ${
                      active ? 'bg-ieee-orange text-white shadow-sm' : 'text-slate-500 hover:text-ieee-orange'
                    }`}
                  >
                    <TabIcon className="h-4 w-4" aria-hidden="true" />
                    {label}
                    {id === 'outbox' && needsAttention > 0 && (
                      <span
                        className={`rounded-full px-1.5 font-mono text-[10px] ${active ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800'}`}
                      >
                        {needsAttention}
                        <span className="sr-only"> need attention</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div id="mail-tabpanel" role="tabpanel" aria-labelledby={`mail-tab-${tab}`} className="mt-4">
              {tab === 'templates' &&
                (templates === null && templatesLoading ? (
                  <div className="grid gap-3 md:grid-cols-2" aria-label="Loading templates">
                    <div className="h-32 animate-pulse rounded-2xl border border-black/5 bg-white" />
                    <div className="h-32 animate-pulse rounded-2xl border border-black/5 bg-white" />
                  </div>
                ) : templates === null ? (
                  loadFailed('The templates could not be read', templatesError, () => void loadTemplates(), templatesLoading)
                ) : (
                  <TemplateList
                    templates={templates}
                    usage={usage}
                    creatingStarters={creatingStarters}
                    onOpen={(template) => openEditor(template)}
                    onNew={() => openEditor(null)}
                    onCreateStarters={() => void createStarters()}
                  />
                ))}

              {tab === 'outbox' && (
                <OutboxPanel
                  entries={log}
                  loading={logLoading}
                  error={logError}
                  connection={connection}
                  formTitles={formTitles}
                  onReload={() => void loadLog()}
                />
              )}

              {tab === 'branding' &&
                settings === null &&
                (settingsLoading ? (
                  <div className="h-96 animate-pulse rounded-2xl border border-black/5 bg-white" aria-label="Loading branding" />
                ) : (
                  loadFailed('The branding could not be read', settingsError, () => void loadSettings(), settingsLoading)
                ))}
              {/* Kept mounted and only hidden on the other tabs, so an unsaved branding draft
                  survives a look at the templates or the outbox. */}
              {settings !== null && (
                <div hidden={tab !== 'branding'}>
                  <BrandingForm settings={settings} onSaved={setSettings} />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {editing && (
          <TemplateEditor
            key={editing.key}
            template={editing.template}
            settings={settings ?? FALLBACK_SETTINGS}
            connection={connection}
            usedBy={editingUsedBy}
            defaultTestAddress={adminAuthService.getCurrentAdmin()?.email ?? ''}
            onClose={() => setEditing(null)}
            onSaved={handleSaved}
            onDeleted={handleDeleted}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
