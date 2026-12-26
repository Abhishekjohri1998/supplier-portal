import { QueryClient, useMutation, type UseMutationOptions } from '@tanstack/react-query';

export type Role = 'buyer' | 'manager' | 'supplier';
export interface Me { id: string; name: string; role: Role }
export type SupplierState = 'candidate' | 'approved' | 'active' | 'blocked';
export interface Supplier { _id: string; name: string; country: string; state: SupplierState; eligible: boolean; next: SupplierState[] }
export interface PartItem { itemNumber: string; name: string; modelNode: string | null }
export interface Part { _id: string; partNumber: string; name: string; description: string; items: PartItem[]; model: { bytes: number; attribution: string } }
export type RfqStatus = 'draft' | 'pending_approval' | 'approved' | 'sent' | 'closed' | 'award_pending' | 'awarded';
export interface Person { id: string; name: string }
export interface RfqRow {
  _id: string; code: string; title: string; partId: string; partNumber: string; quantity: number; currency: string; status: RfqStatus;
  bidList: { supplierId: string; name: string }[]; responseDays: number; createdBy: Person; approvedBy: Person | null; rejectionReason: string | null;
  approvalDueAt: string | null; escalatedAt: string | null; sentAt: string | null; deadline: string | null; reminderSentAt: string | null; quotesReceived?: number;
  award: { splits: { supplierId: string; name: string; share: number }[]; reason: string; recommendedBy: Person; decidedBy: Person | null } | null;
}
export interface Rfq extends RfqRow { items: PartItem[] }

export const COST_FIELDS = ['material', 'process', 'overhead', 'tooling', 'logistics', 'margin', 'total'] as const;
export type CostField = (typeof COST_FIELDS)[number];
export interface Flag { code: string; message: string; suggestion?: number | null }
export interface Cell {
  original: number | null; raw: string | null; source: string | null; confidence: number; flags: Flag[]; open: boolean;
  resolutions: { action: 'corrected' | 'accepted'; value: number; by: Person; at: string }[];
}
export type QuoteStatus = 'queued' | 'reading' | 'to_confirm' | 'confirmed' | 'failed';
export interface Quote {
  _id: string; supplierId: string; version: number; status: QuoteStatus; statusNote: string | null; submittedAt: string; rev: number; openCount: number;
  file: { id: string; name: string; size: number }; notes: string[]; confirmedBy: Person | null;
  currency: { original: string | null; source: string | null; flags: Flag[]; open: boolean; resolution: { value: string; by: Person } | null } | null;
  lines: { itemNumber: string; cells: Record<CostField, Cell> }[];
}
export interface Invitation {
  _id: string; code: string; title: string; partNumber: string; quantity: number; currency: string; items: PartItem[];
  status: 'sent' | 'closed' | 'awarded'; sentAt: string; deadline: string; quoteCount: number; yourShare: number | null;
}
export interface OwnQuote {
  id: string; version: number; status: QuoteStatus; statusNote: string | null; submittedAt: string; submittedBy: string; file: { id: string; name: string; size: number };
  currency: { original: string | null; flags: Flag[] } | null; lines: { itemNumber: string; cells: Record<CostField, { original: number | null; flags: Flag[] }> }[]; notes: string[];
}
export interface Anchor { node: string; position: [number, number, number]; normal: [number, number, number] }
export interface Comment { _id: string; parentId: string | null; anchor: Anchor | null; body: string; author: { id: string; name: string; role: Role }; createdAt: string }
export interface Notice { _id: string; type: string; message: string; at: string; rfqId: string }
export interface AuditEntry { seq: number; at: string; actor: { name: string; role: string }; action: string; entity: { type: string; label: string }; data: Record<string, unknown>; hash: string }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const isForm = options.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: options.body === undefined || isForm ? {} : { 'Content-Type': 'application/json' },
    body: isForm ? (options.body as FormData) : options.body === undefined ? undefined : JSON.stringify(options.body),
  }).catch(() => { throw new ApiError(0, 'offline', 'The portal cannot be reached. Check your connection and try again.'); });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.code ?? 'error', data?.message ?? 'Something went wrong. Please try again.');
  return data as T;
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: (count, error) => count < 2 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) } },
});

/** A change on the server. The live connection refreshes the screens, and this does it too in case that is down. */
export function useAction<V = void, R = unknown>(run: (input: V) => Promise<R>, options: UseMutationOptions<R, Error, V> = {}) {
  return useMutation({ ...options, mutationFn: run, onSettled: () => queryClient.invalidateQueries() });
}
