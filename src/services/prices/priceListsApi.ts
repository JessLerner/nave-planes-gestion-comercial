export type PriceListScope = 'manage' | 'supervisor';

export type PriceListVersion = {
  id: string;
  brand: string;
  name: string;
  effective_date: string;
  version_number?: number;
  status?: 'draft' | 'published_to_managers' | 'archived';
};

export type PriceListItemView = {
  id: string;
  price_list_version_id: string;
  model: string;
  plan_type: string;
  total_installments: number;
  basic_value: number;
  pure_installment: number;
  delivery_terms: string | null;
  cuota_1_value?: number;
  first_header?: string | null;
  normal_1?: number | null;
  normal_3?: number | null;
  ultra?: number | null;
};

export type PriceListSegmentView = {
  id?: string;
  price_list_item_id: string;
  installment_from: number;
  installment_to: number;
  total_value: number;
  source_label?: string | null;
  sort_order: number;
};

export type PriceListsResponse = {
  can_sync?: boolean;
  success: boolean;
  message?: string;
  scope?: PriceListScope;
  versions?: PriceListVersion[];
  items?: PriceListItemView[];
  segments?: PriceListSegmentView[];
};

async function request<T>(token: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(35000);
  const response = await fetch('/api/price-lists', {
    ...init,
    signal: init?.signal ? AbortSignal.any([init.signal,timeout]) : timeout,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers },
  });
  const payload = await response.json() as T & { message?: string; success?: boolean };
  if (!response.ok || payload.success === false) throw new Error(payload.message || 'No se pudo procesar la lista de precios.');
  return payload;
}

export const getPriceLists = (token: string) => request<PriceListsResponse>(token);
export type PriceSheetResult = { brand: string; status: 'published' | 'pending_review' | 'unchanged' | 'error' | 'indeterminate'; message?: string };
export type PriceSheetJob = {
  id: string;
  state: 'pending' | 'running' | 'success' | 'error';
  message: string | null;
  results: PriceSheetResult[] | null;
  backup_verified?: number;
  backup_total?: number;
};
export const getPriceSheetJob = (token: string, signal: AbortSignal) =>
  request<{ job: PriceSheetJob | null; last_success_at?: string | null }>(token, {
    signal, method: 'POST', body: JSON.stringify({ action: 'sheet_job_status' }),
  });
export const syncMonthlyPriceSheet = (token: string) => request<{ success: boolean; job: PriceSheetJob }>(token, {
  method: 'POST', body: JSON.stringify({ action: 'sync_google_sheet' }),
});
