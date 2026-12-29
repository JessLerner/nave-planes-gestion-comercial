import { init } from '@embedpdf/pdfium';
import wasm from '@embedpdf/pdfium/pdfium.wasm';
import { degrees, drawImage, PDFDocument } from 'pdf-lib';

const maxInputBytes = 8 * 1024 * 1024;
const maxPixelsPerPage = 9_000_000;
export const maxReceiptRasterPixels = 12_000_000;
const maxPages = 3;
const pointsToPixels = 300 / 72;
const requiredPermissions = 0x004 | 0x400 | 0x800;

export class ReceiptRasterError extends Error {}

export async function rasterizeAuthorizedReceipt(bytes: Uint8Array, remainingPixels: number) {
  if (!bytes.length || bytes.length > maxInputBytes) {
    throw new ReceiptRasterError('El comprobante excede el límite de tamaño para incorporarlo.');
  }

  const engine = await init({
    instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
      const instance = new WebAssembly.Instance(wasm, imports);
      receive(instance, wasm);
      return instance.exports;
    },
  });
  engine.PDFiumExt_Init();
  // The package exposes these Emscripten runtime exports but omits them from its declarations.
  const memory = engine.pdfium as typeof engine.pdfium & {
    _malloc(size: number): number;
    _free(pointer: number): void;
    HEAPU8: Uint8Array;
  };
  const input = memory._malloc(bytes.length);
  if (!input) throw new ReceiptRasterError('No se pudo reservar memoria para leer el comprobante.');

  let document = 0;
  try {
    memory.HEAPU8.set(bytes, input);
    document = engine.FPDF_LoadMemDocument(input, bytes.length, '');
    if (!document) throw new ReceiptRasterError('El comprobante requiere contraseña de apertura o no se puede leer.');
    const revision = engine.FPDF_GetSecurityHandlerRevision(document);
    const permissions = engine.FPDF_GetDocUserPermissions(document) >>> 0;
    if (!engine.EPDF_IsEncrypted(document) || revision < 3 || revision > 6 ||
        (permissions & requiredPermissions) !== requiredPermissions) {
      throw new ReceiptRasterError('El comprobante no acredita permiso de ensamblado e impresión de alta calidad.');
    }
    if (engine.FPDF_GetSignatureCount(document) !== 0 || engine.FPDF_GetFormType(document) !== 0) {
      throw new ReceiptRasterError('El comprobante tiene firmas o formularios que requieren conservar el original por separado.');
    }

    const pageCount = engine.FPDF_GetPageCount(document);
    if (pageCount < 1 || pageCount > maxPages) {
      throw new ReceiptRasterError('El comprobante excede el límite de páginas para incorporarlo.');
    }
    const output = await PDFDocument.create();
    let usedPixels = 0;

    for (let index = 0; index < pageCount; index++) {
      const sourcePage = engine.FPDF_LoadPage(document, index);
      if (!sourcePage) throw new ReceiptRasterError('No se pudo leer una página del comprobante.');

      let bitmap = 0;
      try {
        const pageWidth = engine.FPDF_GetPageWidthF(sourcePage);
        const pageHeight = engine.FPDF_GetPageHeightF(sourcePage);
        const width = Math.ceil(pageWidth * pointsToPixels);
        const height = Math.ceil(pageHeight * pointsToPixels);
        const pixels = width * height;
        if (!Number.isSafeInteger(pixels) || width < 1 || height < 1 || pixels > maxPixelsPerPage ||
            usedPixels + pixels > remainingPixels) {
          throw new ReceiptRasterError('El comprobante excede el límite de resolución y memoria del expediente.');
        }
        usedPixels += pixels;
        bitmap = engine.FPDFBitmap_Create(width, height, 1);
        if (!bitmap) throw new ReceiptRasterError('No se pudo reservar memoria para renderizar el comprobante.');
        if (!engine.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff)) {
          throw new ReceiptRasterError('No se pudo preparar una página del comprobante.');
        }
        engine.FPDF_RenderPageBitmap(bitmap, sourcePage, 0, 0, width, height, 0, 1);

        const rgb = new Uint8Array(pixels * 3);
        const stride = engine.FPDFBitmap_GetStride(bitmap);
        const offset = engine.FPDFBitmap_GetBuffer(bitmap);
        const bgra = memory.HEAPU8;
        if (!offset || stride < width * 4 || offset + stride * height > bgra.length) {
          throw new ReceiptRasterError('El comprobante devolvió una imagen inválida.');
        }
        for (let y = 0, target = 0; y < height; y++) {
          for (let x = 0, source = offset + y * stride; x < width; x++, source += 4, target += 3) {
            rgb[target] = bgra[source + 2];
            rgb[target + 1] = bgra[source + 1];
            rgb[target + 2] = bgra[source];
          }
        }

        const image = output.context.flateStream(rgb, {
          Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
          BitsPerComponent: 8, Width: width, Height: height,
        });
        const page = output.addPage([pageWidth, pageHeight]);
        const imageKey = page.node.newXObject('Receipt', output.context.register(image));
        page.pushOperators(...drawImage(imageKey, {
          x: 0, y: 0, width: pageWidth, height: pageHeight,
          rotate: degrees(0), xSkew: degrees(0),
          ySkew: degrees(0),
        }));
      } finally {
        if (bitmap) engine.FPDFBitmap_Destroy(bitmap);
        engine.FPDF_ClosePage(sourcePage);
      }
    }
    return { bytes: await output.save(), usedPixels };
  } finally {
    if (document) engine.FPDF_CloseDocument(document);
    memory._free(input);
  }
}
