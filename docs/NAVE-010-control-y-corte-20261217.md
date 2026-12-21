# NAVE-010 · Control de transporte y corte de Listas

17/12/2026 · Preparación local. Pendientes la ejecución Google, la aceptación y el corte. No hay autorización productiva en esta etapa.

## Revisión reproducible

- Candidato previo cf481a87, main remoto 4e9cf5e, integración 08cac00 y generador dff43ff. PR #13 abierta con parche equivalente y #18 abierta ya incluida por ascendencia. No superponerlas.
- Revisar con `git diff 08cac00 dff43ff`. Tres declaraciones de Listas y cinco de ventas, alias, Fox, borradores y minuta. Quedan intactas las de Legajos y suscripciones por cliente. Generación temporal de 69 archivos con versiones únicas y SHA-256 iguales a los originales. Ningún SQL aplicado. Las versiones locales dependen del orden y no se usan como ledger remoto.
- Revertir solo el ajuste con `git revert dff43ff` en la rama de conciliación. Para recuperar el candidato anterior usar la rama intacta codex/nave-010-corte. Esto no revierte un esquema remoto.

## Actualización periódica de la hoja oficial

Jesica opera Google, Apps Script y Supabase con sus cuentas. Se reutiliza el proyecto existente sin repetir el piloto. La referencia privada de NAVE-010 identifica la hoja 02/12 LISTAS NAVE.PLAN - DICIEMBRE. Scoring queda fuera.

Un disparador de edición detecta cambios directos, pero puede perder recálculos, importaciones y escrituras indirectas. Usar un único temporizador de cinco minutos. Cada llamada firmada consulta la cola. Edge admite una lectura automática cuando han pasado al menos 15 minutos desde la creación del último trabajo, incluso manual. La demora depende del temporizador y de la ejecución de Google. El botón manual queda disponible y puede esperar al siguiente ciclo.

La cola admite un solo trabajo activo. La firma liga la solicitud a la hoja y el identificador de reclamo impide reprogramar por reenvío. Se leen los resultados calculados de A1:O250. Por marca se compara el SHA-256 del contenido interpretado con la versión publicada. Una marca idéntica no genera versión. Ante error o fecha anterior se conserva la última válida de esa marca. Los trabajos sí quedan registrados aunque no cambien precios. NAVE.Plan lee Supabase al abrir Listas. Recargar si la pantalla ya estaba abierta.

### Pasos de Jesica para la ventana autorizada

1. Antes del corte confirmar la hoja mensual por ID y permiso lector. Mantener desactivados los temporizadores de Listas. En Apps Script usar Listas.gs y appsscript.json de apps-script/price-sheet-bridge. Verificar acceso a la API de Sheets, lectura de hojas y solicitudes externas. Restringir editores del proyecto.
2. Tras los pasos 1 a 3 del corte, configurar en secretos de Supabase Edge LISTAS_DB_URL, LISTAS_PROBE_ONLY=false, LISTAS_SHEET_ID oficial y LISTAS_INGEST_SECRET exclusivo, aleatorio y de al menos 32 caracteres. Dejar LISTAS_AUTO_ADMIN_ID ausente. En las propiedades de Apps Script cargar el mismo ID y secreto y LISTAS_INGEST_URL con la URL HTTPS de ingest-price-sheet. Nunca compartir valores por chat.
3. Solo al autorizar el paso 4, coordinar PRICE_SHEETS_BRIDGE_MODE=edge y PRICE_SHEETS_SPREADSHEET_ID coincidente en el Worker. Desde Administración General solicitar una actualización y ejecutar actualizarListas una vez en Apps Script con la cuenta de Jesica. Autorizar los permisos indicados. Verificar el resultado por marca en NAVE.Plan antes de automatizar. El mensaje de entrega del script solo confirma transporte.
4. Tras aceptación y autorización de automatización, configurar LISTAS_AUTO_ADMIN_ID en Edge con el UUID de profiles.id de la cuenta responsable con rol admin en NAVE.Plan. El rol direccion por sí solo no habilita la programación. Sin una cuenta admin autorizada dejar el valor ausente. El receptor ignora identidades enviadas por el script.
5. En Apps Script abrir Activadores, añadir un activador para actualizarListas, implementación principal, basado en tiempo, temporizador por minutos, cada cinco minutos. Guardar una sola vez. Revisar Ejecuciones y el último trabajo en Listas. Comprobar que una lectura idéntica conserva la versión y que el siguiente cambio válido aparece al recargar.
6. Para pausar o cambiar de mes eliminar el activador, retirar LISTAS_AUTO_ADMIN_ID y esperar a que termine el trabajo activo. Confirmar la nueva fuente oficial y actualizar los tres ID de hoja en conjunto. Repetir la aceptación autorizada antes de reactivar. Para detener todo el puente seguir la contingencia. El modo off del Worker por sí solo no detiene Edge.

## Corte futuro sujeto a autorización expresa

1. Confirmar fuente y permisos, responsables, reservas exclusivas, aviso de inicio, main vigente, revisión desplegada, automatismos, ledger, respaldo recuperable y versión compatible compilada para el SHA elegido. Detener activadores y trabajos en curso antes del cambio.
2. Bloquear lectura y escritura de /api/price-lists y /api/price-sheet-bridge y aislar la entrada Edge. Comprobar bloqueo efectivo antes de 052 y disponibilidad de rutas ajenas. Ante cualquier fallo detener el corte.
3. Con autorización específica aplicar solo las migraciones de Listas pendientes según ledger, en orden 052, 053, 054, 055. Verificar conservación de valores privados, versiones e historial. Publicar el Worker compatible con PRICE_SHEETS_BRIDGE_MODE=off. Verificar lectura controlada y POST deshabilitado antes de reabrir.
4. Tras autorización para la primera sincronización, cotejar el ID mensual por canal privado, mantener lectura exclusiva de Google, configurar Edge y modo edge y ejecutar una única actualización manual desde Administración General. Sin OCR ni circulares.
5. Registrar SHA, versión Worker, fecha, responsable, resultado por marca, tramos, sellados, conservación de listas anteriores y visibilidad de Cuota 1. El handler permite Dirección y Administración y omite la columna para otros perfiles. Confirmar política y verificar respuestas, exportaciones y registros antes de aceptar. Dejar constancia de aceptación de Dirección y aviso de cierre.

## Contingencia

Antes de 052 se puede retirar la barrera tras confirmar que el esquema sigue intacto. Después de 052 el Worker previo consulta una columna eliminada. Mantener la barrera si falla la lectura, recuperar una versión compatible y validar antes de reabrir. Ante fallo de ingesta detener también Apps Script y Edge, aislar trabajos pendientes y usar modo off en el Worker compatible para servir las últimas listas válidas. Conservar historial y esquema. Toda restauración destructiva requiere decisión separada.
