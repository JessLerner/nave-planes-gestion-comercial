export type PriceListScope = 'manage' | 'manager' | 'supervisor';

export type PriceListVersion = {
  id: string;
  brand: string;
  name: string;
  effective_date: string;
  version_number?: number;
  status?: 'draft' | 'published_to_managers' | 'archived';
};

export type PriceListConfirmation = Omit<PriceListVersion, 'id' | 'status'> & {
  id: string;
  price_list_version_id: string;
  confirmed_at: string | null;
  status: 'pending' | 'confirmed' | 'superseded';
};

export type PriceListItemView = {
  id: string;
  price_list_version_id: string;
  model: string;
  source_key?: string;
  circular_identity?: string | null;
  plan_type: string;
  total_installments: number;
  basic_value: number;
  pure_installment: number;
  upfront_stamp_value?: number;
  delivery_terms: string | null;
  cuota_1_value?: number;
  subscription_normal_1?: number | null;
  subscription_normal_3?: number | null;
  subscription_ultra?: number | null;
  normal_1?: number | null;
  normal_3?: number | null;
  ultra?: number | null;
  base_surcharge?: number;
  surcharge_amount?: number;
  subscription_value: number;
};

export type PriceListSegmentView = {
  id?: string;
  price_list_item_id: string;
  installment_from: number;
  installment_to: number;
  total_value: number;
  stamp_value?: number | string;
  source_label?: string | null;
  sort_order: number;
};
export type PriceListSource = { price_list_version_id: string; commercial_document_id: string; original_filename: string; document_type: string; effective_date: string | null; issued_on?: string | null };

export type PriceListsResponse = {
  success: boolean;
  message?: string;
  scope?: PriceListScope;
  versions?: PriceListVersion[];
  confirmations?: PriceListConfirmation[];
  items?: PriceListItemView[];
  segments?: PriceListSegmentView[];
  sources?: PriceListSource[];
};

async function request<T>(token: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/price-lists', {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers },
  });
  const payload = await response.json() as T & { message?: string; success?: boolean };
  if (!response.ok || payload.success === false) throw new Error(payload.message || 'No se pudo procesar la lista de precios.');
  return payload;
}

export const getPriceLists = (token: string) => request<PriceListsResponse>(token);
export const publishPriceList = (token: string, versionId: string) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'publish', version_id: versionId }) });
export const saveSurcharges = (token: string, versionId: string, surcharges: Array<{ item_id: string; surcharge_amount: number }>) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'save_surcharges', version_id: versionId, surcharges }) });
export const saveSubscriptions = (token: string, versionId: string, subscriptions: Array<{ item_id: string; normal_1: number; normal_3: number; ultra: number }>) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'save_subscriptions', version_id: versionId, subscriptions }) });
export const confirmPriceList = (token: string, versionId: string) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'confirm', version_id: versionId }) });
export const createRenaultDraft = (token: string, draft: Record<string, unknown>) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'create_renault_draft', ...draft }) });
export const createMgDraft = (token: string, draft: Record<string, unknown>) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'create_mg_draft', ...draft }) });
export const createAssistedDraft = (token: string, draft: Record<string, unknown>) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'create_assisted_draft', ...draft }) });
export const getBnaRate = (token: string) => request<{ success: boolean; exchange_rate: number; exchange_rate_source: string }>(token, { method: 'POST', body: JSON.stringify({ action: 'get_bna_rate' }) });
export const archivePriceList = (token: string, versionId: string) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'archive', version_id: versionId }) });
export const saveOfficialValues = (token: string, versionId: string, items: unknown[]) => request<PriceListsResponse>(token, { method: 'POST', body: JSON.stringify({ action: 'save_official_values', version_id: versionId, items }) });
export const createPriceListUpdateDraft = (token: string, update: { base_version_id: string; mode: 'partial' | 'full'; confirm_full_replacement: boolean; decisions: unknown[]; incoming: unknown[] }) => request<{ success: boolean; version_id: string }>(token, { method: 'POST', body: JSON.stringify({ action: 'create_update_draft', ...update }) });

export const importPriceCircular = (token: string, circular: Record<string, unknown>) => request<{ success: boolean; version_id: string; existing_published: boolean }>(token, { method: 'POST', body: JSON.stringify({ action: 'import_price_circular', ...circular }) });
