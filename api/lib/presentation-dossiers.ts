import { EncryptedPDFError, PDFDocument, PDFName } from 'pdf-lib';

export class UnreadableDossierPdf extends Error {
  constructor(readonly reason: 'protected' | 'invalid') { super(reason); }
}

export async function loadDossierPdf(bytes: Uint8Array) {
  try {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!document.getPageCount()) throw new Error('PDF vacío.');
    return document;
  } catch (error) {
    throw new UnreadableDossierPdf(error instanceof EncryptedPDFError || (error instanceof Error && error.message.startsWith('Input document to `PDFDocument.load` is encrypted.')) ? 'protected' : 'invalid');
  }
}

export function dossierPdfError(label: string, error: UnreadableDossierPdf) {
  return error.reason === 'protected'
    ? label + ': el PDF está protegido. Usá una copia sin protección provista por el emisor.'
    : label + ': el PDF no se puede leer. Usá un PDF válido, JPG o PNG.';
}

type MediaType = 'application/pdf' | 'image/jpeg' | 'image/png';

export type RenderedAttachment = {
  bytes: Uint8Array;
  type: MediaType;
};

type RenderedDossiers = {
  salesMinute: Uint8Array;
  contractFront: Uint8Array;
  administrativeAttachments: readonly RenderedAttachment[];
  cashSheet: Uint8Array;
  cashAttachments: readonly RenderedAttachment[];
};

async function append(
  output: PDFDocument,
  file: RenderedAttachment,
  firstPageOnly = false,
) {
  if (file.type === 'application/pdf') {
    const source = await loadDossierPdf(file.bytes);
    const pages = firstPageOnly ? [0] : source.getPageIndices();
    if (!pages.length) throw new Error('El PDF no contiene páginas.');
    for (const index of pages) source.getPage(index).node.delete(PDFName.of('Annots'));
    for (const page of await output.copyPages(source, pages)) output.addPage(page);
    return;
  }

  const image = file.type === 'image/jpeg'
    ? await output.embedJpg(file.bytes)
    : await output.embedPng(file.bytes);
  const page = output.addPage();
  const dimensions = image.scaleToFit(page.getWidth() - 48, page.getHeight() - 48);
  page.drawImage(image, {
    ...dimensions,
    x: (page.getWidth() - dimensions.width) / 2,
    y: (page.getHeight() - dimensions.height) / 2,
  });
}

// The caller supplies attachments applicable to this sale in the approved order.
export async function composeAdministrativeDossier(
  salesMinute: Uint8Array, contractFront: Uint8Array, attachments: readonly RenderedAttachment[],
) {
  const output = await PDFDocument.create();
  await append(output, { type: 'application/pdf', bytes: salesMinute });
  await append(output, { type: 'application/pdf', bytes: contractFront }, true);
  for (const attachment of attachments) await append(output, attachment);
  return output.save();
}

export async function composeCashDossier(
  sheet: Uint8Array, attachments: readonly RenderedAttachment[], contractFront?: Uint8Array,
) {
  const output = await PDFDocument.create();
  await append(output, { type: 'application/pdf', bytes: sheet });
  if (contractFront) await append(output, { type: 'application/pdf', bytes: contractFront }, true);
  for (const attachment of attachments) await append(output, attachment);
  return output.save();
}

export async function composePresentationDossiers(input: RenderedDossiers) {
  const [administrative, cash] = await Promise.all([
    composeAdministrativeDossier(input.salesMinute, input.contractFront, input.administrativeAttachments),
    composeCashDossier(input.cashSheet, input.cashAttachments),
  ]);
  return { administrative, cash };
}
