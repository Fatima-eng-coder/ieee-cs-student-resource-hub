import { lazy, Suspense, type ReactNode } from 'react';

/*
 * Pages that load on their own rather than with the main bundle.
 *
 * The gate and the ticket page are opened on phones at an entrance. Both stand outside the public
 * layout (no 3D background, no navbar) and load separately, so the camera scanner and its WASM
 * decoder never reach anyone else's download. The ticketing and email pages of the portal pull in
 * the QR library, which no other portal page needs.
 */
export const VerifierPage = lazy(() => import('@/pages/verifier/VerifierPage'));
export const TicketPage = lazy(() => import('@/pages/public/TicketPage'));
export const AdminTicketsPage = lazy(() => import('@/pages/admin/AdminTicketsPage'));
export const AdminVerifiersPage = lazy(() => import('@/pages/admin/AdminVerifiersPage'));
export const AdminMailPage = lazy(() => import('@/pages/admin/AdminMailPage'));

/** A standalone page loading on its own: a plain dark screen until it arrives. */
export function Standalone({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="min-h-dvh bg-ieee-ink" />}>{children}</Suspense>;
}

/** A lazily loaded portal page, inside the portal layout. */
export function PortalLazy({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="p-6 text-sm text-slate-400">Loading…</div>}>{children}</Suspense>;
}
