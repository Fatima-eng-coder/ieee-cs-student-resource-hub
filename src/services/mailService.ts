import { supabase } from '@/lib/supabase';
import { SITE_URL, formatTicketCode, ticketUrl } from '@/config/site';
import { ticketQrDataUrl } from '@/utils/qr';
import {
  DEFAULT_TEMPLATES,
  answersByLabel,
  renderMail,
  withTicketBlock,
  type MailBranding,
  type MailContext,
  type RenderedMail,
} from '../../supabase/functions/_shared/mailTemplate';
import type {
  MailConnection,
  MailLogEntry,
  MailLogStatus,
  MailSettings,
  MailTemplate,
  MailTemplateKind,
  Ticket,
} from '@/types';

/**
 * Site email: templates, the society's branding, and the log of everything sent or copied.
 *
 * Nothing in the browser sends mail. The send-mail Edge Function does, with a provider key that
 * lives only in the function's secrets. This module edits what it uses, asks it to send, and --
 * for when no provider is connected, or an admin would rather send from their own inbox -- renders
 * exactly the same message locally so it can be copied out, with the same template code the
 * function uses (supabase/functions/_shared/mailTemplate.ts).
 */

export type { MailBranding, MailContext, RenderedMail };
export { MAIL_PLACEHOLDERS, bodyCarriesTicket } from '../../supabase/functions/_shared/mailTemplate';

const templateColumns = 'id,name,kind,subject,body,updated_at';
const settingsColumns = 'sender_name,reply_to,logo_url,accent_color,footer_text,updated_at';
const logColumns = 'id,kind,status,form_id,response_id,ticket_id,template_id,to_email,to_name,subject,error,created_at,sent_at';

function friendlyError(error: { code?: string; message?: string }): Error {
  const lower = (error.message ?? '').toLowerCase();
  if (error.code === '42501' || lower.includes('row-level security') || lower.includes('permission denied')) {
    return new Error('Only content managers can manage site email.');
  }
  if (lower.includes('mail_settings_reply_to_check')) return new Error('The reply-to address does not look like an email address.');
  if (lower.includes('mail_settings_accent_color_check')) return new Error('The accent colour must be a hex colour such as #ff6c0c.');
  if (lower.includes('mail_templates_subject_check')) return new Error('Please give the template a subject.');
  if (lower.includes('mail_templates_name_check')) return new Error('Please give the template a name.');
  if (lower.includes('network') || lower.includes('fetch')) {
    return new Error('We could not reach the server. Please check your connection and try again.');
  }
  return new Error(error.message || 'That could not be saved right now. Please try again.');
}

async function refreshAuthSession(): Promise<void> {
  const { error } = await supabase.auth.refreshSession();
  if (error) console.warn('Could not refresh auth session before protected action', error);
}

const toTemplate = (row: Record<string, unknown>): MailTemplate => ({
  id: row.id as string,
  name: row.name as string,
  kind: row.kind as MailTemplateKind,
  subject: row.subject as string,
  body: row.body as string,
  updatedAt: row.updated_at as string,
});

const toLog = (row: Record<string, unknown>): MailLogEntry => ({
  id: row.id as string,
  kind: row.kind as MailLogEntry['kind'],
  status: row.status as MailLogStatus,
  formId: (row.form_id as string | null) ?? null,
  responseId: (row.response_id as string | null) ?? null,
  ticketId: (row.ticket_id as string | null) ?? null,
  templateId: (row.template_id as string | null) ?? null,
  toEmail: row.to_email as string,
  toName: row.to_name as string,
  subject: row.subject as string,
  error: (row.error as string | null) ?? null,
  createdAt: row.created_at as string,
  sentAt: (row.sent_at as string | null) ?? null,
});

/** The society's look, as the template renderer wants it. */
export function brandingFrom(settings: MailSettings): MailBranding {
  return {
    senderName: settings.senderName,
    logoUrl: settings.logoUrl || `${SITE_URL}/brand-logo.png`,
    accentColor: settings.accentColor,
    footerText: settings.footerText,
    siteUrl: SITE_URL,
  };
}

/** Today in the form the templates' {{date}} shows. */
export function mailDate(date = new Date()): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Renders a template for one ticket holder. With `withQr` the QR is drawn locally as a data URL:
 * right for an on-screen preview, and for the copy flow the QR is copied as an image separately.
 */
export async function renderForTicket(
  template: Pick<MailTemplate, 'subject' | 'body'>,
  settings: MailSettings,
  ticket: Pick<Ticket, 'code' | 'attendeeName' | 'attendeeEmail'>,
  formTitle: string,
  options: { withQr?: boolean; answers?: Record<string, string> } = {}
): Promise<RenderedMail> {
  const context: MailContext = {
    name: ticket.attendeeName,
    email: ticket.attendeeEmail,
    formTitle,
    ticketCode: formatTicketCode(ticket.code),
    ticketLink: ticketUrl(ticket.code),
    ticketQrUrl: options.withQr ? await ticketQrDataUrl(ticket.code, 440) : null,
    answers: options.answers,
    date: mailDate(),
  };
  // As the send-mail function does for a ticket email: the message carries the ticket whichever
  // template was picked, so what is copied out here matches what Send would have emailed.
  return renderMail(withTicketBlock(template), brandingFrom(settings), context);
}

export interface SendResult {
  ticketId: string;
  status: 'sent' | 'failed' | 'skipped';
  error?: string;
}

/** Calls the function; a missing deployment is reported in words, not as a stack trace. */
const NOT_DEPLOYED = 'Email sending is not set up yet (the send-mail function is not deployed). Use the copy buttons for now.';

async function invokeMail<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('send-mail', { body });
  if (error) {
    const context = (error as { context?: Response }).context;
    // The function's own errors come back as JSON { error } in words meant for an admin; those
    // are shown as they are. Only a missing function (404 with no such body) or no answer at all
    // means email is not deployed -- matching on the words "not found" would also swallow a real
    // error such as a provider reporting an unknown key.
    if (context && typeof context.json === 'function') {
      let parsed: { error?: string } | null = null;
      try {
        parsed = (await context.clone().json()) as { error?: string };
      } catch {
        parsed = null;
      }
      if (parsed?.error) throw new Error(parsed.error);
      if (context.status === 404) throw new Error(NOT_DEPLOYED);
    }
    if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') {
      throw new Error(NOT_DEPLOYED);
    }
    throw new Error(error.message || 'The mail service could not be reached.');
  }
  return data as T;
}

export const mailService = {
  async getSettings(): Promise<MailSettings> {
    const { data, error } = await supabase.from('mail_settings').select(settingsColumns).maybeSingle();
    if (error) throw friendlyError(error);
    const row = (data ?? {}) as Record<string, string>;
    return {
      senderName: row.sender_name ?? 'IEEE CS CUI',
      replyTo: row.reply_to ?? '',
      logoUrl: row.logo_url ?? '',
      accentColor: row.accent_color ?? '#ff6c0c',
      footerText: row.footer_text ?? '',
      updatedAt: row.updated_at ?? '',
    };
  },

  async saveSettings(input: Omit<MailSettings, 'updatedAt'>): Promise<MailSettings> {
    await refreshAuthSession();
    const { data: userData } = await supabase.auth.getUser();
    const { error } = await supabase
      .from('mail_settings')
      .update({
        sender_name: input.senderName.trim(),
        reply_to: input.replyTo.trim().toLowerCase(),
        logo_url: input.logoUrl.trim(),
        accent_color: input.accentColor.trim().toLowerCase(),
        footer_text: input.footerText.trim(),
        updated_by: userData.user?.id ?? null,
      })
      .eq('id', true);
    if (error) throw friendlyError(error);
    return this.getSettings();
  },

  async listTemplates(): Promise<MailTemplate[]> {
    const { data, error } = await supabase.from('mail_templates').select(templateColumns).order('name', { ascending: true });
    if (error) throw friendlyError(error);
    return (data ?? []).map((row) => toTemplate(row as Record<string, unknown>));
  },

  async createTemplate(input: Pick<MailTemplate, 'name' | 'kind' | 'subject' | 'body'>): Promise<MailTemplate> {
    await refreshAuthSession();
    const { data: userData } = await supabase.auth.getUser();
    const { data, error } = await supabase
      .from('mail_templates')
      .insert({
        name: input.name.trim(),
        kind: input.kind,
        subject: input.subject.trim(),
        body: input.body,
        created_by: userData.user?.id ?? null,
      })
      .select(templateColumns)
      .single();
    if (error) throw friendlyError(error);
    return toTemplate(data as Record<string, unknown>);
  },

  async updateTemplate(id: string, input: Pick<MailTemplate, 'name' | 'kind' | 'subject' | 'body'>): Promise<MailTemplate> {
    await refreshAuthSession();
    const { data, error } = await supabase
      .from('mail_templates')
      .update({ name: input.name.trim(), kind: input.kind, subject: input.subject.trim(), body: input.body })
      .eq('id', id)
      .select(templateColumns)
      .maybeSingle();
    if (error) throw friendlyError(error);
    if (!data) throw new Error('That template no longer exists.');
    return toTemplate(data as Record<string, unknown>);
  },

  async deleteTemplate(id: string): Promise<void> {
    await refreshAuthSession();
    const { error, count } = await supabase.from('mail_templates').delete({ count: 'exact' }).eq('id', id);
    if (error) throw friendlyError(error);
    if (count === 0) throw new Error('That template no longer exists.');
  },

  /** The two starting templates, created only when there are none yet. */
  async createDefaultTemplates(): Promise<MailTemplate[]> {
    const created: MailTemplate[] = [];
    for (const template of DEFAULT_TEMPLATES) {
      created.push(await this.createTemplate(template));
    }
    return created;
  },

  async listLog(options: { formId?: string; ticketIds?: string[]; limit?: number } = {}): Promise<MailLogEntry[]> {
    let query = supabase.from('mail_log').select(logColumns).order('created_at', { ascending: false }).limit(options.limit ?? 200);
    if (options.formId) query = query.eq('form_id', options.formId);
    if (options.ticketIds && options.ticketIds.length > 0) query = query.in('ticket_id', options.ticketIds);
    const { data, error } = await query;
    if (error) throw friendlyError(error);
    return (data ?? []).map((row) => toLog(row as Record<string, unknown>));
  },

  /** A registration's answers by question label, for {{answer:Label}} in a copied message. */
  async answersForResponse(responseId: string): Promise<Record<string, string>> {
    const { data, error } = await supabase
      .from('form_responses')
      .select('id,answers,field_labels')
      .eq('id', responseId)
      .maybeSingle();
    if (error) throw friendlyError(error);
    return answersByLabel(data);
  },

  /** Records that an admin copied a message out to send it themselves. */
  async logCopied(entry: { formId: string | null; ticketId: string | null; templateId: string | null; toEmail: string; toName: string; subject: string }): Promise<void> {
    const { data: userData } = await supabase.auth.getUser();
    const { error } = await supabase.from('mail_log').insert({
      kind: 'ticket',
      status: 'copied',
      form_id: entry.formId,
      ticket_id: entry.ticketId,
      template_id: entry.templateId,
      to_email: entry.toEmail,
      to_name: entry.toName,
      subject: entry.subject,
      requested_by: userData.user?.id ?? null,
      sent_at: new Date().toISOString(),
    });
    if (error) throw friendlyError(error);
  },

  /** Whether the function is deployed and a provider is configured. Never throws. */
  async connection(): Promise<MailConnection> {
    try {
      const data = await invokeMail<{ configured: boolean; provider: 'brevo' | 'resend' | null; from: string | null }>({ action: 'status' });
      return { reachable: true, configured: Boolean(data?.configured), provider: data?.provider ?? null, from: data?.from ?? null };
    } catch {
      return { reachable: false, configured: false, provider: null, from: null };
    }
  },

  /** Emails the given tickets with a template. Each result says sent, failed or skipped. */
  async sendTickets(ticketIds: string[], templateId: string): Promise<SendResult[]> {
    await refreshAuthSession();
    try {
      const data = await invokeMail<{ results: SendResult[] }>({ action: 'send', ticketIds, templateId });
      return data?.results ?? [];
    } catch (err) {
      // Both callers only offer Send after connection() found the function, so no answer here is an
      // answer lost on the way back (a dropped connection, usually), not a missing deployment -- and
      // the server may still be sending. "Use the copy buttons" would have people emailed twice.
      if (err instanceof Error && err.message === NOT_DEPLOYED) {
        throw new Error(
          'The email service did not answer, perhaps because the connection dropped. It may still be sending some of these, so do not send them by hand.'
        );
      }
      throw err;
    }
  },

  /** A test message to an address of the admin's choosing, with sample values. */
  async sendTest(templateId: string, to: string): Promise<void> {
    await refreshAuthSession();
    await invokeMail<{ status: string }>({ action: 'test', templateId, to: to.trim() });
  },

  /** Sends every confirmation still waiting in the queue (e.g. the function was not deployed yet). */
  /**
   * One run of the queue (at most a few dozen emails). `requeued` went back to the queue with a
   * reason (a daily limit, an outage); `remaining` were not reached this run.
   */
  async flushQueued(): Promise<FlushSummary> {
    await refreshAuthSession();
    const data = await invokeMail<Partial<Omit<FlushSummary, 'stoppedBecause'>> & { stoppedBecause?: string }>({ action: 'flush' });
    return {
      sent: data?.sent ?? 0,
      requeued: data?.requeued ?? 0,
      failed: data?.failed ?? 0,
      skipped: data?.skipped ?? 0,
      remaining: data?.remaining ?? 0,
      stoppedBecause: data?.stoppedBecause ?? null,
    };
  },

  /** Sends one skipped or failed confirmation again, on a manager's say-so. */
  async resendConfirmation(logId: string): Promise<{ result: 'sent' | 'requeued' | 'failed' | 'skipped'; stoppedBecause: string | null }> {
    await refreshAuthSession();
    const data = await invokeMail<{ result?: 'sent' | 'requeued' | 'failed' | 'skipped'; stoppedBecause?: string }>({
      action: 'resend',
      logId,
    });
    return { result: data?.result ?? 'failed', stoppedBecause: data?.stoppedBecause ?? null };
  },
};

export interface FlushSummary {
  sent: number;
  requeued: number;
  failed: number;
  skipped: number;
  remaining: number;
  stoppedBecause: string | null;
}
