# Plantillas privadas y rectificación documental

PRESENTATION_PRIVATE_TEMPLATES es un binding de solo lectura del Worker. Debe apuntar a almacenamiento privado autorizado, con las claves rev17/v1/administrative.json y rev17/v1/sales-minute.pdf. Las bases exportadas de los originales se cargan sólo tras comprobar equivalencia visual y aprobar sus campos y requisitos. Los adjuntos del expediente se siguen consultando en la base operativa autorizada. El bucket de plantillas no recibe ventas ni documentos del cliente.

Ambos PDF usan el supervisor que confirmó la presentación, identificado por el evento guardado. Si no consta su Legajo, se indica el faltante. La fecha de venta de Caja es la fecha de la cantada. Los PDF ya emitidos conservan su contenido. C18 queda vacía mientras no exista regla para esa fila y C19 mantiene SUM(C14:C18).

Una rectificación de una confirmada debe crear una revisión documental nueva, con la operación, revisión previa, motivo, actor y fecha. El evento de confirmación original sigue siendo inmutable. Está pendiente decidir qué rol puede rectificar y si la nueva revisión requiere aprobación adicional.

Caja usa las claves privadas rev17/v1/cash.json y rev17/v1/cash-sheet.pdf. El manifiesto aprobado debe mapear supervisor, saleDate, seller, subscription, client, brand, cashTotal y paymentAmountC14 a paymentAmountC17. El campo seller se ubica en el pie, fuera de la grilla de importes.

El orden de composición es Planilla de Caja, primera página del contrato, tarjeta de pago cuando corresponde y comprobante aplicable. La tarjeta se lee como adjunto privado payment_card de la operación autorizada. Un importe LAPOS acredita pago con tarjeta. Si hay importe de Mercado Pago, se exige que el medio subyacente esté acreditado en el borrador a partir del comprobante revisado. La ausencia de esa revisión devuelve un faltante explícito al generar. Efectivo solo conserva el frente sin incorporar tarjeta ni comprobante. Transferencia incorpora comprobante.
