# Plantillas privadas y rectificación documental

PRESENTATION_PRIVATE_TEMPLATES es un binding de solo lectura del Worker. Debe apuntar a almacenamiento privado autorizado, con las claves rev17/v1/administrative.json y rev17/v1/sales-minute.pdf. Las bases exportadas de los originales se cargan sólo tras comprobar equivalencia visual y aprobar sus campos y requisitos. Los adjuntos del expediente se siguen consultando en la base operativa autorizada. El bucket de plantillas no recibe ventas ni documentos del cliente.

Ambos PDF usan el supervisor que confirmó la presentación, identificado por el evento guardado. Si no consta su Legajo, se indica el faltante. La fecha de venta de Caja es la fecha de la cantada. Los PDF ya emitidos conservan su contenido. C18 queda vacía mientras no exista regla para esa fila y C19 mantiene SUM(C14:C18).

Una rectificación de una confirmada debe crear una revisión documental nueva, con la operación, revisión previa, motivo, actor y fecha. El evento de confirmación original sigue siendo inmutable. Está pendiente decidir qué rol puede rectificar y si la nueva revisión requiere aprobación adicional.
