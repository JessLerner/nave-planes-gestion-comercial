import { composeAdministrativeDossier, type RenderedAttachment } from './lib/presentation-dossiers';
import { fillTemplate, MissingPresentationFields, type PresentationTemplate } from './lib/presentation-template-pdf';

export type PrivatePresentationTemplates = {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> } | null>;
};

export async function readAdministrativeTemplate(storage: PrivatePresentationTemplates): Promise<{
  template: PresentationTemplate;
  required: string[];
  optional: string[];
} | null> {
  const [manifest, pdf] = await Promise.all([
    storage.get('rev17/v1/administrative.json'),
    storage.get('rev17/v1/sales-minute.pdf'),
  ]);
  if (!manifest || !pdf) return null;
  const value = await manifest.json() as {
    approvedForGeneration?: boolean; fields?: PresentationTemplate['fields']; required?: string[]; optional?: string[];
  } | null;
  const known = new Set(['debit_authorization', 'secured_delivery', 'dni_front', 'dni_back',
    'email_confirmation', 'debit_holder_front', 'debit_holder_back', 'used_car_registration']);
  if (value?.approvedForGeneration !== true || !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields) ||
      !Array.isArray(value.required) || !Array.isArray(value.optional)) return null;
  const kinds = [...value.required, ...value.optional];
  if (new Set(kinds).size !== kinds.length || !kinds.every(kind => known.has(kind)) ||
      !['dni_front', 'dni_back', 'secured_delivery'].every(kind => value.required!.includes(kind))) return null;
  if (value.fields.supervisor?.required !== true) return null;
  if (!Object.values(value.fields).every(field => typeof field?.name === 'string' && typeof field.required === 'boolean')) return null;
  return { template: { pdf: new Uint8Array(await pdf.arrayBuffer()), fields: value.fields },
    required: value.required, optional: value.optional };
}

export async function renderAdministrative(snapshot: {
  contractFront: Uint8Array;
  documents: ReadonlyMap<string, RenderedAttachment>;
  values: Record<string, string | null>;
  debit: string;
}, config: NonNullable<Awaited<ReturnType<typeof readAdministrativeTemplate>>>) {
  const required = new Set(config.required);
  if (snapshot.debit === 'si') required.add('debit_authorization');
  const missing = [...required].filter(kind => !snapshot.documents.has(kind));
  if (missing.length) throw new MissingPresentationFields(missing);
  const canonicalOrder = ['debit_authorization', 'secured_delivery', 'dni_front', 'dni_back',
    'debit_holder_front', 'debit_holder_back', 'email_confirmation', 'used_car_registration'];
  const selected = new Set([...required, ...config.optional]);
  if (snapshot.debit === 'no') selected.delete('debit_authorization');
  const attachments = canonicalOrder.flatMap(kind => {
    const attachment = snapshot.documents.get(kind);
    return selected.has(kind) && attachment ? [attachment] : [];
  });
  const minute = await fillTemplate(config.template, snapshot.values);
  return composeAdministrativeDossier(minute, snapshot.contractFront, attachments);
}
