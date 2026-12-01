import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';

export interface TicketMenuItem {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/** Roughly four items' height: below this much room under the button, the menu opens upwards. */
const ROOM_NEEDED = 220;

/**
 * A row's less frequent actions -- edit, history, cancel, delete -- behind one button.
 *
 * Drawn in a portal with fixed positioning because the ticket table scrolls sideways on narrower
 * laptops, and a box that scrolls clips anything absolutely positioned inside it: the last row's
 * menu would open into nothing. Being fixed, it would also float away from its row once the page
 * moved, so any scroll or resize simply closes it.
 */
export default function TicketActionsMenu({ label, items }: { label: string; items: TicketMenuItem[] }) {
  const [position, setPosition] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const open = position !== null;

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const right = Math.max(8, window.innerWidth - rect.right);
    const below = window.innerHeight - rect.bottom;
    setPosition(
      below < ROOM_NEEDED && rect.top > below
        ? { bottom: window.innerHeight - rect.top + 6, right }
        : { top: rect.bottom + 6, right }
    );
  };

  const close = (returnFocus: boolean) => {
    setPosition(null);
    if (returnFocus) buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setPosition(null);
    };
    const onMove = () => setPosition(null);

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const at = entries.indexOf(document.activeElement as HTMLButtonElement);

    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      entries[(at + 1) % entries.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      entries[(at - 1 + entries.length) % entries.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      entries[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      entries[entries.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      // The menu sits at the end of the document, so letting Tab through would land focus at the
      // bottom of the page instead of the row it came from.
      event.preventDefault();
      close(true);
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openMenu())}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border bg-white transition hover:border-ieee-orange/40 hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60 ${
          open ? 'border-ieee-orange/40 text-ieee-orange' : 'border-black/5 text-slate-600'
        }`}
      >
        <Ellipsis className="h-4 w-4" />
      </button>

      {position &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKeyDown}
            style={{ top: position.top, bottom: position.bottom, right: position.right }}
            className="fixed z-[60] min-w-48 overflow-hidden rounded-xl border border-black/10 bg-white py-1 shadow-[0_18px_40px_rgba(10,10,12,0.18)]"
          >
            {items.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  close(false);
                  item.onSelect();
                }}
                className={`flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm font-medium transition focus:outline-none ${
                  item.danger
                    ? 'text-rose-600 hover:bg-rose-50 focus-visible:bg-rose-50'
                    : 'text-slate-700 hover:bg-cream focus-visible:bg-cream'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}
