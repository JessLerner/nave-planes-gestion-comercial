# Plantillas privadas y rectificación documental

PRESENTATION_PRIVATE_TEMPLATES es un binding de solo lectura del Worker. Debe apuntar a almacenamiento privado autorizado, con las claves rev17/v1/administrative.json y rev17/v1/sales-minute.pdf. Las bases exportadas de los originales se cargan sólo tras comprobar equivalencia visual y aprobar sus campos y requisitos. Los adjuntos del expediente se siguen consultando en la base operativa autorizada. El bucket de plantillas no recibe ventas ni documentos del cliente.

Caja toma el supervisor del equipo registrado en la operación y el Legajo asociado a ese equipo. Si esa relación no está acreditada, falta supervisor histórico. Fila C18 carece de rótulo en el original y queda vacía hasta contar con una regla; C19 mantiene SUM(C14:C18). La fecha de venta o de confirmación sólo se selecciona después de una decisión explícita de Dirección.

Una rectificación de una confirmada debe crear una revisión documental nueva, con la operación, revisión previa, motivo, actor y fecha. El evento de confirmación original sigue siendo inmutable. Está pendiente decidir qué rol puede rectificar y si la nueva revisión requiere aprobación adicional.
