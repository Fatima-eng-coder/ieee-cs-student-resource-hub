import { useState } from 'react';
import { Ban, CircleDashed, History, Pencil, RotateCcw, Share2, Trash2, UserCheck, UserX } from 'lucide-react';
import Avatar from '@/components/ui/Avatar';
import { formatTicketCode } from '@/config/site';
import type { MailLogEntry, Ticket, TicketStatus } from '@/types';
import TicketActionsMenu, { type TicketMenuItem } from './TicketActionsMenu';
import { MailStatePill, TicketStatusPill } from './TicketPills';
import { QUICK_STATUSES, actionBtn, lastChangeText, toolBtn, type ActorNames } from './ticketAdmin';

/**
 * The tickets of one form: a table on a wide screen, a card per person on anything narrower.
 *
 * Built here rather than on AdminTable because the desk needs row selection for its bulk actions,
 * and because a gate-day list is worked on a phone as often as at a desk -- a table that has to be
 * scrolled sideways to reach its buttons is unusable at 375px, so below the widest breakpoint every
 * row becomes a card with the same actions.
 *
 * Rows are shown sixty at a time. A big event has hundreds of registrations, each with a dozen
 * buttons, and the list re-renders on every check-in at the gate.
 */

const PAGE = 60;

const QUICK: Record<(typeof QUICK_STATUSES)[number], { label: string; icon: typeof UserCheck; active: string }> = {
  present: { label: 'Present', icon: UserCheck, active: 'bg-emerald-600 text-white hover:bg-emerald-600' },
  absent: { label: 'Absent', icon: UserX, active: 'bg-rose-600 text-white hover:bg-rose-600' },
  pending: { label: 'Not checked in', icon: CircleDashed, active: 'bg-slate-700 text-white hover:bg-slate-700' },
};

export interface TicketRowHandlers {
  onSetStatus: (ticket: Ticket, status: TicketStatus) => void;
  onShare: (ticket: Ticket) => void;
  onEdit: (ticket: Ticket) => void;
  onHistory: (ticket: Ticket) => void;
  onDelete: (ticket: Ticket) => void;
  onOpenPhoto: (ticket: Ticket) => void;
}

interface TicketListProps extends TicketRowHandlers {
  rows: Ticket[];
  /** Changes when the form, filter or search changes; the list then starts again from the top. */
  resetKey: string;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], select: boolean) => void;
  actors: ActorNames;
  latestMail: Map<string, MailLogEntry>;
  busyIds: ReadonlySet<string>;
}

const displayName = (ticket: Ticket) => ticket.attendeeName.trim() || 'No name given';

function Photo({ ticket, size, onOpen }: { ticket: Ticket; size: 'sm' | 'md'; onOpen: (ticket: Ticket) => void }) {
  const box = size === 'sm' ? 'h-9 w-9' : 'h-11 w-11';
  if (!ticket.photoUrl) return <Avatar name={ticket.attendeeName || '?'} size={size} />;
  return (
    <button
      type="button"
      onClick={() => onOpen(ticket)}
      aria-label={`View the photo of ${displayName(ticket)}`}
      className={`${box} shrink-0 overflow-hidden rounded-full ring-2 ring-white transition hover:ring-ieee-orange/60 focus:outline-none focus-visible:ring-ieee-orange`}
    >
      <img src={ticket.photoUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
    </button>
  );
}

function QuickStatus({
  ticket,
  busy,
  layout,
  onSetStatus,
}: {
  ticket: Ticket;
  busy: boolean;
  layout: 'icons' | 'stacked';
  onSetStatus: (ticket: Ticket, status: TicketStatus) => void;
}) {
  const stacked = layout === 'stacked';
  return (
    <div
      role="group"
      aria-label={`Status of ${displayName(ticket)}`}
      className={
        stacked
          ? 'grid grid-cols-3 overflow-hidden rounded-xl border border-black/10 bg-white'
          : 'inline-flex shrink-0 overflow-hidden rounded-lg border border-black/10 bg-white'
      }
    >
      {QUICK_STATUSES.map((status, index) => {
        const option = QUICK[status];
        const OptionIcon = option.icon;
        const active = ticket.status === status;
        return (
          <button
            key={status}
            type="button"
            aria-pressed={active}
            aria-label={stacked ? undefined : option.label}
            title={`Mark as ${option.label.toLowerCase()}`}
            disabled={busy}
            onClick={() => {
              if (!active) onSetStatus(ticket, status);
            }}
            className={`flex items-center justify-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ieee-orange disabled:cursor-wait disabled:opacity-60 ${
              index > 0 ? 'border-l border-black/10' : ''
            } ${stacked ? 'min-h-12 flex-col gap-0.5 px-1 py-2 text-[11px] font-semibold leading-tight' : 'h-8 w-9'} ${
              active ? option.active : 'text-slate-500 hover:bg-cream hover:text-slate-800'
            }`}
          >
            <OptionIcon className="h-4 w-4" aria-hidden="true" />
            {stacked && <span>{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

function menuItems(ticket: Ticket, handlers: TicketRowHandlers): TicketMenuItem[] {
  const cancelled = ticket.status === 'cancelled';
  return [
    { key: 'edit', label: 'Edit details', icon: <Pencil className="h-4 w-4" />, onSelect: () => handlers.onEdit(ticket) },
    { key: 'history', label: 'Status history', icon: <History className="h-4 w-4" />, onSelect: () => handlers.onHistory(ticket) },
    cancelled
      ? {
          key: 'restore',
          label: 'Restore ticket',
          icon: <RotateCcw className="h-4 w-4" />,
          onSelect: () => handlers.onSetStatus(ticket, 'pending'),
        }
      : {
          key: 'cancel',
          label: 'Cancel ticket',
          icon: <Ban className="h-4 w-4" />,
          onSelect: () => handlers.onSetStatus(ticket, 'cancelled'),
        },
    { key: 'delete', label: 'Delete ticket', icon: <Trash2 className="h-4 w-4" />, onSelect: () => handlers.onDelete(ticket), danger: true },
  ];
}

/** Where a cancelled ticket's status buttons would be: it has to be restored before anyone can use it. */
function RestoreButton({ ticket, busy, onSetStatus, wide }: { ticket: Ticket; busy: boolean; wide?: boolean; onSetStatus: TicketRowHandlers['onSetStatus'] }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => onSetStatus(ticket, 'pending')}
      className={wide ? `${toolBtn} min-h-12 w-full` : actionBtn}
    >
      <RotateCcw className="h-3.5 w-3.5" /> Restore ticket
    </button>
  );
}

export default function TicketList({
  rows,
  resetKey,
  selected,
  onToggle,
  onToggleAll,
  actors,
  latestMail,
  busyIds,
  ...handlers
}: TicketListProps) {
  // Derived rather than reset in an effect: a live update replaces `rows` on every check-in, and
  // must not throw an admin who has scrolled to row 150 back to the first sixty.
  const [paging, setPaging] = useState({ key: resetKey, limit: PAGE });
  const limit = paging.key === resetKey ? paging.limit : PAGE;
  const visible = rows.slice(0, limit);
  const remaining = rows.length - visible.length;

  const ids = rows.map((ticket) => ticket.id);
  const selectedHere = ids.filter((id) => selected.has(id)).length;
  const allSelected = rows.length > 0 && selectedHere === rows.length;
  const someSelected = selectedHere > 0 && !allSelected;
  const selectAllLabel = allSelected ? `Unselect all ${rows.length} tickets` : `Select all ${rows.length} tickets`;

  const selectAll = (
    <input
      type="checkbox"
      checked={allSelected}
      ref={(element) => {
        if (element) element.indeterminate = someSelected;
      }}
      onChange={() => onToggleAll(ids, !allSelected)}
      aria-label={selectAllLabel}
      className="h-4 w-4 cursor-pointer accent-ieee-orange"
    />
  );

  return (
    <div>
      {/* Wide screens: a table. */}
      <div className="hidden overflow-hidden rounded-2xl border border-black/5 bg-white shadow-[0_8px_30px_rgba(10,10,12,0.06)] xl:block">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Tickets for this form</caption>
            <thead className="bg-cream/60 font-mono text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="w-10 px-4 py-3">
                  {selectAll}
                </th>
                <th scope="col" className="px-3 py-3 font-semibold">
                  Attendee
                </th>
                <th scope="col" className="px-3 py-3 font-semibold">
                  Code
                </th>
                <th scope="col" className="px-3 py-3 font-semibold">
                  Status
                </th>
                <th scope="col" className="px-3 py-3 font-semibold">
                  Email
                </th>
                <th scope="col" className="px-4 py-3 text-right font-semibold">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.04]">
              {visible.map((ticket) => {
                const busy = busyIds.has(ticket.id);
                const isSelected = selected.has(ticket.id);
                const change = lastChangeText(ticket, actors);
                return (
                  <tr
                    key={ticket.id}
                    aria-busy={busy || undefined}
                    className={`align-middle transition-colors ${isSelected ? 'bg-orange-50/70' : 'hover:bg-cream/50'}`}
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggle(ticket.id)}
                        aria-label={`Select ${displayName(ticket)}`}
                        className="h-4 w-4 cursor-pointer accent-ieee-orange"
                      />
                    </td>
                    <td className="max-w-72 px-3 py-3">
                      <div className="flex items-center gap-3">
                        <Photo ticket={ticket} size="sm" onOpen={handlers.onOpenPhoto} />
                        <div className="min-w-0">
                          <p className={`truncate font-semibold ${ticket.attendeeName.trim() ? 'text-slate-900' : 'italic text-slate-400'}`}>
                            {displayName(ticket)}
                          </p>
                          <p className="truncate text-xs text-slate-500">{ticket.attendeeEmail || 'No email address'}</p>
                          {ticket.note && (
                            <p className="truncate text-[11px] text-slate-400" title={ticket.note}>
                              Note: {ticket.note}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 font-mono text-[13px] tracking-wide text-slate-700">
                      {formatTicketCode(ticket.code)}
                    </td>
                    <td className="px-3 py-3">
                      <TicketStatusPill status={ticket.status} />
                      <p className="mt-1 whitespace-nowrap text-[11px] text-slate-400">{change ?? 'No change yet'}</p>
                    </td>
                    <td className="px-3 py-3">
                      <MailStatePill entry={latestMail.get(ticket.id)} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        {ticket.status === 'cancelled' ? (
                          <RestoreButton ticket={ticket} busy={busy} onSetStatus={handlers.onSetStatus} />
                        ) : (
                          <QuickStatus ticket={ticket} busy={busy} layout="icons" onSetStatus={handlers.onSetStatus} />
                        )}
                        <button type="button" className={`${actionBtn} h-8`} onClick={() => handlers.onShare(ticket)}>
                          <Share2 className="h-3.5 w-3.5" /> Share
                        </button>
                        <TicketActionsMenu label={`More actions for ${displayName(ticket)}`} items={menuItems(ticket, handlers)} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Phones, tablets and narrow laptops: a card per person. */}
      <div className="xl:hidden">
        <label className="mb-2 inline-flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-xs font-semibold text-slate-600">
          {selectAll}
          <span aria-hidden="true">{allSelected ? 'Unselect all' : `Select all ${rows.length}`}</span>
        </label>
        <ul className="grid gap-3 md:grid-cols-2" aria-label="Tickets for this form">
          {visible.map((ticket) => {
            const busy = busyIds.has(ticket.id);
            const isSelected = selected.has(ticket.id);
            return (
              <li
                key={ticket.id}
                aria-busy={busy || undefined}
                className={`flex flex-col rounded-2xl border p-4 shadow-[0_8px_30px_rgba(10,10,12,0.05)] transition-colors ${
                  isSelected ? 'border-ieee-orange/40 bg-orange-50/60' : 'border-black/5 bg-white'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => onToggle(ticket.id)}
                    aria-label={`Select ${displayName(ticket)}`}
                    className="mt-3 h-4 w-4 shrink-0 cursor-pointer accent-ieee-orange"
                  />
                  <Photo ticket={ticket} size="md" onOpen={handlers.onOpenPhoto} />
                  <div className="min-w-0 flex-1">
                    <p className={`truncate font-semibold ${ticket.attendeeName.trim() ? 'text-slate-900' : 'italic text-slate-400'}`}>
                      {displayName(ticket)}
                    </p>
                    <p className="truncate text-xs text-slate-500">{ticket.attendeeEmail || 'No email address'}</p>
                    <p className="mt-1 font-mono text-xs tracking-wider text-slate-700">{formatTicketCode(ticket.code)}</p>
                  </div>
                </div>

                {/* The status gets a line of its own: beside the name it would leave a phone-width
                    card room for only the first few letters of it. */}
                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <TicketStatusPill status={ticket.status} />
                  <span className="text-xs text-slate-500">{lastChangeText(ticket, actors) ?? 'No change yet'}</span>
                </div>
                {ticket.note && <p className="mt-2 rounded-lg bg-cream px-3 py-2 text-xs text-slate-600">Note: {ticket.note}</p>}

                <div className="mt-3">
                  {ticket.status === 'cancelled' ? (
                    <RestoreButton ticket={ticket} busy={busy} onSetStatus={handlers.onSetStatus} wide />
                  ) : (
                    <QuickStatus ticket={ticket} busy={busy} layout="stacked" onSetStatus={handlers.onSetStatus} />
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between gap-2">
                  <MailStatePill entry={latestMail.get(ticket.id)} />
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button type="button" className={`${actionBtn} h-8`} onClick={() => handlers.onShare(ticket)}>
                      <Share2 className="h-3.5 w-3.5" /> Share
                    </button>
                    <TicketActionsMenu label={`More actions for ${displayName(ticket)}`} items={menuItems(ticket, handlers)} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {remaining > 0 && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className={toolBtn}
            onClick={() => setPaging({ key: resetKey, limit: limit + PAGE })}
          >
            Show {Math.min(PAGE, remaining)} more · {remaining} not shown yet
          </button>
        </div>
      )}
    </div>
  );
}
