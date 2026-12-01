/**
 * Email templates: placeholders in, a branded HTML email and its plain-text twin out.
 *
 * One module for both sides on purpose. The portal renders its live preview and the "copy this
 * message" button with it, and the send-mail Edge Function (Deno) renders what is actually sent
 * with it, so an admin is never shown a preview that differs from the email people receive. It
 * therefore imports nothing and uses no browser or Deno API.
 *
 * Template syntax, kept to what a committee member can write without a manual:
 *
 *   {{name}} {{first_name}} {{email}} {{event}} {{society}} {{date}}
 *   {{ticket_code}} {{ticket_link}}
 *   {{answer:Question label}}         any answer from the registration, by its question
 *   {{ticket_qr}}  {{logo}}           on a line of their own: the ticket QR / the society logo
 *   **bold**   [link text](https://...)   lines starting "- " become a list
 *   a blank line starts a new paragraph
 *
 * Everything a registrant typed is escaped, and it is substituted only AFTER the template's own
 * markup has been read -- so a name such as "[click](javascript:...)" or "<b>" is shown as the
 * characters it is and can never become a link or a tag in someone's inbox.
 */

export interface MailBranding {
  senderName: string;
  logoUrl: string;
  /** #rrggbb */
  accentColor: string;
  footerText: string;
  siteUrl: string;
}

export interface MailContext {
  name?: string;
  email?: string;
  /** The form or event the person registered for. */
  formTitle?: string;
  /** Already formatted for reading, e.g. ABCD-EFGH-JKMN. */
  ticketCode?: string | null;
  ticketLink?: string | null;
  /** A hosted PNG for a real email; a data: URL is fine for an on-screen preview. */
  ticketQrUrl?: string | null;
  /** Answers by question label. */
  answers?: Record<string, string>;
  /** Shown for {{date}}; the caller decides the format. */
  date?: string;
}

export interface MailTemplateInput {
  subject: string;
  body: string;
}

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export interface MailPlaceholder {
  token: string;
  label: string;
  /** Whether it only makes sense on a line of its own. */
  block?: boolean;
  /** Whether it needs a ticket to exist. */
  needsTicket?: boolean;
}

export const MAIL_PLACEHOLDERS: MailPlaceholder[] = [
  { token: '{{name}}', label: 'Full name' },
  { token: '{{first_name}}', label: 'First name' },
  { token: '{{email}}', label: 'Email address' },
  { token: '{{event}}', label: 'Event / form title' },
  { token: '{{society}}', label: 'Society name' },
  { token: '{{date}}', label: "Today's date" },
  { token: '{{ticket_code}}', label: 'Ticket code', needsTicket: true },
  { token: '{{ticket_link}}', label: 'Ticket link', needsTicket: true },
  { token: '{{ticket_qr}}', label: 'Ticket QR (own line)', block: true, needsTicket: true },
  { token: '{{logo}}', label: 'Logo (own line)', block: true },
  { token: '{{answer:Question}}', label: 'An answer, by question' },
];

const PLACEHOLDER = /\{\{\s*([a-z_]+)(?::([^}]+))?\s*\}\}/gi;

/** Private-use characters frame a substitution while the template's own markup is parsed. */
const MARK_OPEN = '';
const MARK_CLOSE = '';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A registration's answers by question label, as the templates' {{answer:Label}} looks them up.
 * Shared so the portal's copy-and-paste message and the emailed one fill the same blanks.
 */
export function answersByLabel(response: { answers: unknown; field_labels: unknown } | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!response || !isPlainObject(response.answers)) return out;
  const labels = isPlainObject(response.field_labels) ? response.field_labels : {};

  for (const [fieldId, raw] of Object.entries(response.answers)) {
    const labelValue = labels[fieldId];
    const label = typeof labelValue === 'string' ? labelValue.trim() : '';
    if (!label) continue;
    let value = '';
    if (Array.isArray(raw)) {
      value = raw.filter((item) => typeof item === 'string' || typeof item === 'number').map(String).join(', ');
    } else if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      value = String(raw);
    }
    out[label] = value.trim();
  }
  return out;
}

/** Whether a template fills in any registration answer. */
export function usesAnswerPlaceholders(template: { subject: string; body: string }): boolean {
  return /\{\{\s*answer\s*:/i.test(`${template.subject}\n${template.body}`);
}

/** Whether a template's body hands over the ticket in any form: its QR, its code or its link. */
export function bodyCarriesTicket(template: { body: string }): boolean {
  return /\{\{\s*ticket_(?:qr|code|link)\s*\}\}/i.test(template.body);
}

/**
 * The template with the ticket added at the end, when its body has no place for the ticket at all.
 *
 * For an email whose job is to deliver a ticket -- one sent from the Tickets page, or the
 * confirmation of a form that hands tickets over as people register -- the decision that the
 * ticket goes out was taken already, on the form or by pressing Send. A template written for
 * something else (a general message picked from the list, a confirmation that predates tickets)
 * must not quietly overrule it and send the person an email with no ticket in it.
 */
export function withTicketBlock<T extends { body: string }>(template: T): T {
  if (bodyCarriesTicket(template)) return template;
  return { ...template, body: `${template.body.trimEnd()}\n\n{{ticket_qr}}` };
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** The plain-text value of one placeholder, or null if it is not a known one. */
function valueFor(key: string, arg: string | undefined, branding: MailBranding, ctx: MailContext): string | null {
  switch (key.toLowerCase()) {
    case 'name':
      return ctx.name?.trim() || 'there';
    case 'first_name':
      return firstName(ctx.name ?? '') || 'there';
    case 'email':
      return ctx.email ?? '';
    case 'event':
    case 'form_title':
      return ctx.formTitle ?? '';
    case 'society':
      return branding.senderName;
    case 'date':
      return ctx.date ?? '';
    case 'ticket_code':
      return ctx.ticketCode ?? '';
    case 'ticket_link':
      return ctx.ticketLink ?? '';
    case 'answer': {
      if (!arg) return '';
      const wanted = arg.trim().toLowerCase();
      const entry = Object.entries(ctx.answers ?? {}).find(([label]) => label.trim().toLowerCase() === wanted);
      return entry ? entry[1] : '';
    }
    default:
      return null;
  }
}

function isSafeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(href.trim());
}

/** Fills placeholders with plain text: for the subject and the text version. */
function fillPlain(template: string, branding: MailBranding, ctx: MailContext): string {
  return template.replace(PLACEHOLDER, (whole, key: string, arg: string | undefined) => {
    const value = valueFor(key, arg, branding, ctx);
    return value === null ? whole : value;
  });
}

/**
 * One line of the body as HTML. Placeholders become marked slots first, the template's markup is
 * read, and only then are the slots filled -- with escaped text, or for a link's address with a
 * checked URL.
 */
function inlineHtml(line: string, branding: MailBranding, ctx: MailContext): string {
  const slots: { key: string; value: string }[] = [];
  const marked = line.replace(PLACEHOLDER, (whole, key: string, arg: string | undefined) => {
    const value = valueFor(key, arg, branding, ctx);
    if (value === null) return whole;
    slots.push({ key: key.toLowerCase(), value });
    return `${MARK_OPEN}${slots.length - 1}${MARK_CLOSE}`;
  });

  const slotPattern = new RegExp(`${MARK_OPEN}(\\d+)${MARK_CLOSE}`, 'g');
  const linkStyle = `color:${branding.accentColor};font-weight:600;`;

  // In a link's address a slot is the raw value (checked afterwards); in text it is escaped. The
  // ticket link is the one value the site itself generates, so on its own it becomes clickable.
  const unmarkUrl = (text: string) => text.replace(slotPattern, (_m, index: string) => slots[Number(index)]?.value ?? '');
  const unmarkText = (text: string, linkTicket: boolean) =>
    text.replace(slotPattern, (_m, index: string) => {
      const slot = slots[Number(index)];
      if (!slot) return '';
      if (linkTicket && slot.key === 'ticket_link' && isSafeHref(slot.value)) {
        return `<a href="${escapeHtml(slot.value)}" style="${linkStyle}">${escapeHtml(slot.value)}</a>`;
      }
      return escapeHtml(slot.value);
    });

  // The template's own text is escaped; the slots pass through untouched for now.
  let html = escapeHtml(marked);

  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawHref: string) => {
    const href = unmarkUrl(rawHref.replace(/&amp;/g, '&'));
    const text = unmarkText(label, false);
    if (!isSafeHref(href)) return text;
    return `<a href="${escapeHtml(href)}" style="${linkStyle}">${text}</a>`;
  });

  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  // Bare links the TEMPLATE contains become clickable -- before the slots are filled, so a URL
  // somebody typed into a registration answer is never turned into a link.
  // A link stops where a slot starts, and never ends in sentence punctuation or the bracket it was
  // written inside: those stay as text after it.
  html = html.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,;:!?)\]])/g, (_m, lead: string, url: string) =>
    `${lead}<a href="${url}" style="color:${branding.accentColor};">${url}</a>`
  );

  return unmarkText(html, true);
}

function ticketBlockHtml(ctx: MailContext, branding: MailBranding): string {
  if (!ctx.ticketCode) return '';
  const qr = ctx.ticketQrUrl
    ? `<img src="${escapeHtml(ctx.ticketQrUrl)}" width="220" height="220" alt="Ticket QR code" style="display:block;margin:0 auto 12px;width:220px;height:220px;border:0;" />`
    : '';
  const link = ctx.ticketLink
    ? `<div style="margin-top:10px;font-size:13px;"><a href="${escapeHtml(ctx.ticketLink)}" style="color:${branding.accentColor};font-weight:600;">Open your ticket</a></div>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td align="center" style="background:#faf8f3;border:1px solid #ece7dd;border-radius:14px;padding:22px 16px;">${qr}<div style="font-family:Consolas,Menlo,monospace;font-size:20px;letter-spacing:3px;font-weight:700;color:#111827;">${escapeHtml(ctx.ticketCode)}</div><div style="margin-top:6px;font-size:12px;color:#6b7280;">Show this QR code at the entrance.</div>${link}</td></tr></table>`;
}

function logoBlockHtml(branding: MailBranding): string {
  if (!branding.logoUrl) return '';
  return `<div style="text-align:center;margin:16px 0;"><img src="${escapeHtml(branding.logoUrl)}" alt="${escapeHtml(branding.senderName)}" height="64" style="height:64px;width:auto;border:0;" /></div>`;
}

/** The body: paragraphs, lists, and the block placeholders on lines of their own. */
function bodyHtml(body: string, branding: MailBranding, ctx: MailContext): string {
  const blocks = body.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out: string[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim() !== '');
    if (lines.length === 0) continue;

    let paragraph: string[] = [];
    let list: string[] = [];
    const flushParagraph = () => {
      if (paragraph.length) {
        out.push(`<p style="margin:0 0 14px;line-height:1.6;">${paragraph.join('<br />')}</p>`);
        paragraph = [];
      }
    };
    const flushList = () => {
      if (list.length) {
        out.push(`<ul style="margin:0 0 14px;padding-left:20px;line-height:1.6;">${list.map((item) => `<li style="margin:0 0 4px;">${item}</li>`).join('')}</ul>`);
        list = [];
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^\{\{\s*ticket_qr\s*\}\}$/i.test(trimmed)) {
        flushParagraph();
        flushList();
        out.push(ticketBlockHtml(ctx, branding));
      } else if (/^\{\{\s*logo\s*\}\}$/i.test(trimmed)) {
        flushParagraph();
        flushList();
        out.push(logoBlockHtml(branding));
      } else if (/^[-*]\s+/.test(trimmed)) {
        flushParagraph();
        list.push(inlineHtml(trimmed.replace(/^[-*]\s+/, ''), branding, ctx));
      } else {
        flushList();
        paragraph.push(inlineHtml(trimmed, branding, ctx));
      }
    }
    flushParagraph();
    flushList();
  }

  return out.join('');
}

function bodyText(body: string, branding: MailBranding, ctx: MailContext): string {
  return body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (/^\{\{\s*ticket_qr\s*\}\}$/i.test(trimmed)) {
        if (!ctx.ticketCode) return '';
        return [`Ticket code: ${ctx.ticketCode}`, ctx.ticketLink ? `Your ticket: ${ctx.ticketLink}` : ''].filter(Boolean).join('\n');
      }
      if (/^\{\{\s*logo\s*\}\}$/i.test(trimmed)) return '';
      return fillPlain(line, branding, ctx)
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function renderMail(template: MailTemplateInput, branding: MailBranding, ctx: MailContext): RenderedMail {
  const subject = fillPlain(template.subject, branding, ctx).replace(/\s+/g, ' ').trim();
  const accent = /^#[0-9a-f]{6}$/i.test(branding.accentColor) ? branding.accentColor : '#ff6c0c';
  const brand = { ...branding, accentColor: accent };

  const header = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" height="44" style="height:44px;width:auto;border:0;vertical-align:middle;" /><span style="display:inline-block;vertical-align:middle;margin-left:12px;font-size:17px;font-weight:700;color:#111827;">${escapeHtml(brand.senderName)}</span>`
    : `<span style="font-size:17px;font-weight:700;color:#111827;">${escapeHtml(brand.senderName)}</span>`;

  const footer = [
    // The branding form invites a line or two, and its preview keeps the breaks; so does the email.
    brand.footerText ? escapeHtml(brand.footerText.trim()).replace(/\r\n?|\n/g, '<br />') : '',
    brand.siteUrl ? `<a href="${escapeHtml(brand.siteUrl)}" style="color:#6b7280;">${escapeHtml(brand.siteUrl.replace(/^https?:\/\//, ''))}</a>` : '',
  ]
    .filter(Boolean)
    .join('<br />');

  const html = `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(subject)}</title></head><body style="margin:0;padding:0;background:#f4f2ec;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ec;padding:24px 12px;"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #ece7dd;"><tr><td style="height:5px;background:${accent};font-size:0;line-height:0;">&nbsp;</td></tr><tr><td style="padding:22px 28px 6px;font-family:Arial,Helvetica,sans-serif;">${header}</td></tr><tr><td style="padding:14px 28px 8px;font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1f2937;">${bodyHtml(template.body, brand, ctx)}</td></tr><tr><td style="padding:14px 28px 24px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#6b7280;border-top:1px solid #f1ede4;">${footer}</td></tr></table></td></tr></table></body></html>`;

  const textFooter = [brand.footerText, brand.siteUrl].filter(Boolean).join('\n');
  const text = `${bodyText(template.body, brand, ctx)}${textFooter ? `\n\n--\n${textFooter}` : ''}`;

  return { subject, html, text };
}

/** Starting points offered when a committee member creates their first templates. */
export const DEFAULT_TEMPLATES: { name: string; kind: 'confirmation' | 'ticket' | 'general'; subject: string; body: string }[] = [
  {
    name: 'Registration received',
    kind: 'confirmation',
    subject: 'We received your registration for {{event}}',
    body: `Hi {{first_name}},

Thank you for registering for **{{event}}**. Your registration has been received.

{{ticket_qr}}

If you have any questions, just reply to this email.

Regards,
{{society}}`,
  },
  {
    name: 'Your event ticket',
    kind: 'ticket',
    subject: 'Your ticket for {{event}}',
    body: `Hi {{first_name}},

Here is your ticket for **{{event}}**. Please keep it ready on your phone or printed; it will be scanned at the entrance.

{{ticket_qr}}

- Ticket code: {{ticket_code}}
- Registered as: {{name}}

See you there!
{{society}}`,
  },
];
