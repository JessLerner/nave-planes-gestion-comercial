import { PDFDocument, PDFName } from 'pdf-lib';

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
    const source = await PDFDocument.load(file.bytes, { updateMetadata: false });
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
export async function composePresentationDossiers(input: RenderedDossiers) {
  const administrative = await PDFDocument.create();
  await append(administrative, { type: 'application/pdf', bytes: input.salesMinute });
  await append(administrative, { type: 'application/pdf', bytes: input.contractFront }, true);
  for (const attachment of input.administrativeAttachments) await append(administrative, attachment);

  const cash = await PDFDocument.create();
  await append(cash, { type: 'application/pdf', bytes: input.cashSheet });
  for (const attachment of input.cashAttachments) await append(cash, attachment);
  return { administrative: await administrative.save(), cash: await cash.save() };
}
