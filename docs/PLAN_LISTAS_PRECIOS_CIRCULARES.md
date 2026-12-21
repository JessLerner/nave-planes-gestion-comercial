# Plan de implementación: listas de precios y circulares

**Estado:** en implementación  
**Última actualización:** 27/11/2026

## Objetivo

Incorporar en Nave un módulo de listas de precios de planes de ahorro, a partir de circulares oficiales de cada marca. Debe conservar la fuente, generar listas exportables, aplicar sellado de Provincia de Buenos Aires y controlar la publicación comercial por estructura.

## Decisiones cerradas

- No se incorporará IA. La importación será mecánica: Excel estructurado, adaptadores por formato PDF o carga asistida verificable.
- Administración General y Dirección cargan, corrigen y publican listas para Gerencia.
- Las listas no usan PIN ni `localStorage`. Los permisos se aplican en Supabase y en las APIs.
- Una lista puede asociar varias circulares de una misma marca/período: precios, cuotas, adjudicación asegurada y condiciones comerciales.
- La marca se detecta cuando sea posible, pero Administración/Dirección siempre puede confirmarla o corregirla.
- La lista se publica por marca, vigencia y versión. Las versiones anteriores conservan su historial.
- El sellado se calcula siempre para Provincia de Buenos Aires y se suma exclusivamente a las cuotas/rangos indicados por la circular. Renault es la excepción operativa: se muestra y cobra como **Cuota 0 · Sellado**, antes de la cuota 1.
- Mientras se valida su circular de origen, el importador Renault adiciona $15.000 a cada cuota publicada para aproximar la lista comercial utilizada por vendedores y supervisores. El adicional queda centralizado y es revisable.
- MG se muestra en pesos. Al publicar se toma dólar vendedor Banco Nación, se guarda fecha, fuente y cotización aplicada, y Administración/Dirección puede corregirlo manualmente dejando auditoría.

## Circuito de publicación

```text
Administración General / Dirección
  carga documentos + arma lista + define sobrepauta base (> $0)
        ↓
Lista publicada para Gerencia
  aún no visible para Supervisión
        ↓
Cada gerente confirma su estructura
  conserva o incrementa sobrepautas por modelo
        ↓
Lista vigente para Supervisión de esa estructura
```

### Sobrepautas

- La sobrepauta es obligatoria y mayor que cero para todos los modelos antes de publicar al circuito comercial.
- Cada gerente administra sólo los valores de las estructuras a su cargo.
- El gerente puede conservar la sobrepauta recibida o incrementarla. Nunca puede disminuirla por debajo de la base publicada.
- Puede aplicar un mismo importe a todos los modelos de una marca o editar modelo por modelo.
- Supervisores sólo ven `Suscripción = Cuota 1 + sobrepauta final`; no ven los valores componentes.
- En una circular nueva se propone el último valor confirmado por esa estructura y marca. Se muestra: **"¿Confirmás los valores de sobrepauta establecidos en el tramo anterior?"**.
- La aceptación o modificación crea una confirmación nueva; no altera la lista anterior.

## Tabla visible

Columnas permanentes:

`Modelo | Tipo Plan | Cuotas | Valor Básico | Cuota Pura | Cuota 1 (Gerencia) | Sobrepauta (Gerencia) | Suscripción | Entregas Pactadas`

Entre `Suscripción` y `Entregas Pactadas`, se agregan columnas de cuotas dinámicas.

- Cuotas 2 a 12: se preservan con el mayor detalle disponible en la circular.
- Desde cuota 13: se agrupan tramos consecutivos cuando la diferencia de cuota total sea de hasta $30.000.
- La salida comercial usa un máximo de cuatro columnas de cuotas: `2 a 12`, `13 a 44`, `45 a 84` y `85 a 120` cuando aplique. Cada una muestra el mayor importe de los tramos oficiales que la cruzan, para no subestimar pagos.
- La suscripción es el dato prioritario: se destaca visualmente en pantalla, XLSX y PDF.
- Pantalla, Excel y PDF usan la misma función de agrupamiento.
- La impresión se prepara para A4 apaisado. Si no entra con legibilidad, continúa en otra hoja A4.

## Modelo de datos propuesto

- `commercial_documents`: repositorio común de archivos comerciales.
- `price_list_versions`: marca, vigencia, estado, cotización MG, auditoría y versión.
- `price_list_sources`: documentos asociados a una lista.
- `price_list_items`: modelo-plan y valores oficiales.
- `price_list_installment_segments`: tramos originales, importes y componentes de sellado.
- `price_list_structure_confirmations`: confirmación de lista por gerente/estructura.
- `price_list_item_surcharges`: sobrepauta final por modelo dentro de cada confirmación.

El alcance de estructura se resuelve desde la jerarquía existente `gerente → supervisor → equipo`, usando los datos operativos de Nave; no se duplica esa jerarquía dentro del módulo.

## Permisos requeridos

| Acción | Administración / Dirección | Gerencia | Supervisión |
| --- | --- | --- | --- |
| Cargar y asociar circulares | Sí | No | No |
| Corregir valores oficiales | Sí | No | No |
| Publicar para Gerencia | Sí | No | No |
| Editar sobrepauta | Base | Sólo aumentar, en su estructura | No |
| Confirmar para Supervisión | No requerido | Sí, en su estructura | No |
| Consultar lista confirmada | Sí | Sí, en su estructura | Sí, en su estructura |
| Ver cuota 1 / sobrepauta | Sí | Sí, en su estructura | No |

## Importación mecánica

1. Excel estructurado: primer importador para Renault.
2. PDF con texto: adaptadores pequeños por marca/formato.
3. Carga asistida: cuando un formato cambie o un PDF sea escaneado, Administración completa los campos necesarios. No se inventan importes.

Adaptadores iniciales:

- Renault (Excel).
- Citroën / Peugeot.
- Fiat / Jeep / RAM.
- MG (PDF textual, carga, cotización BNA/manual, conversión ARS y borrador revisable).
- Leapmotor, cuando exista una circular real para validar el formato.

## Implementación

- [x] Aplicar en Supabase la migración `20261031_033_price_lists_circulars.sql` (confirmado el 31/10/2026).
- [x] Revisar y reemplazar el catálogo actual de `PriceListModule` sin duplicar su lógica de presentación útil.
- [x] Crear migración de tablas, índices, restricciones y auditoría.
- [x] Crear bucket y políticas para `commercial_documents`.
- [x] Crear políticas RLS y funciones de autorización por estructura.
- [x] Crear APIs/repositorios específicos de listas de precios; dejar de usar el estado genérico de `AppContext` para este módulo.
- [x] Definir tipos TypeScript y DTOs de lectura por rol.
- [x] Implementar funciones puras: sellado BA, conversión MG, validación de sobrepautas y agrupamiento de tramos.
- [x] Implementar carga de documentos y asociación de múltiples fuentes a una lista.
- [x] Implementar editor/revisión para Administración y Dirección.
- [x] Implementar publicación a Gerencia.
- [x] Implementar revisión de sobrepautas, copia del período anterior, aplicación masiva y edición por modelo para Gerencia.
- [x] Implementar confirmación por estructura.
- [x] Implementar vista restringida de Supervisión.
- [x] Implementar importador Excel de Renault, con adicional transitorio de $15.000 por cuota y sellado Renault como Cuota 0.
- [x] Permitir edición posterior de importes oficiales por Administración/Dirección y aumentos posteriores de sobrepauta por Gerencia.
- [x] Permitir retirar del circuito comercial listas erróneas o anteriores, preservando su historial administrativo.
- [x] Separar las listas retiradas de la vista activa y permitir consultarlas en Historial de listas por mes/año.
- [x] Implementar carga asistida universal: circular(es) adjuntas y planilla de transcripción explícita, sin inferir importes.
- [ ] Implementar adaptadores PDF iniciales.
- [x] Incorporar OCR mecánico local para las circulares visuales de Stellantis.
- [ ] Mapear y validar la plantilla Peugeot/Citroën sobre el texto OCR extraído.
- [ ] Mapear y validar la plantilla Fiat/Jeep/RAM sobre el texto OCR extraído.
- [ ] Añadir revisión obligatoria por página para circulares OCR: ningún valor OCR se publica sin contraste con la ficha visual fuente.
- [x] Implementar exportación XLSX y PDF imprimible A4 apaisado para Administración/Dirección, Gerencia y Supervisión.
- [x] Agregar pruebas unitarias de cálculos y agrupamiento.
- [ ] Agregar pruebas de autorización, visibilidad y regresión por rol.
- [ ] Validar con circulares reales y usuarios de prueba antes de despliegue.

El parser Renault fue contrastado contra la planilla de septiembre de 2026 y recupera 10 planes con sus tramos. Su circuito crea borradores revisables; falta la validación funcional con una fuente vigente y usuarios de prueba.

Actualización 27/11/2026: la carga asistida ya crea borradores para Peugeot, Citroën, Fiat, Jeep/RAM y Leapmotor con sus fuentes oficiales asociadas. La planilla exige valores y tramos completos, que siguen sujetos a revisión administrativa antes de publicar. No había circulares reales versionadas en el worktree para validar una plantilla específica o publicar una lista.

## Pendiente de validación con Administración

- Renault: contrastar los importes comerciales generados contra la lista final aprobada por Administración, especialmente la regla transitoria de $15.000 por cuota y la selección del mayor valor en cada bloque comercial. No se modifica hasta disponer de esa validación.

## Criterios de aceptación

- No se publica una lista comercial con una sobrepauta vacía o igual a cero.
- Un gerente no puede reducir la sobrepauta ni confirmar estructuras ajenas.
- Un supervisor no puede leer listas pendientes, cuota 1 ni sobrepauta.
- Una lista nueva propone los valores previamente confirmados y exige confirmación por estructura.
- Los importes de sellado y los tramos visibles coinciden con las circulares fuente.
- Una lista puede componerse de varias circulares asociadas.
- La exportación, impresión y pantalla muestran el mismo valor de cada tramo y suscripción.

## Ensayo aislado de transición entre esquema y Worker

Los archivos de Listas `20261128_052_secure_price_list_factory_values.sql` y
`20261129_053_price_list_partial_updates.sql` se ejecutan en ese orden.
La 053 de Legajos tiene un nombre distinto y REV-05 registra su versión aplicada
como `20261130120446`. Los números 052 y 053 son ordinales de archivo. Las
versiones generadas por el manifiesto sirven al bootstrap local. Antes del corte,
cotejar el registro remoto en modo lectura y documentar los identificadores reales
de la secuencia que se autorice. Mantener intacta la migración de Legajos.

1. Preparar una base descartable con el esquema anterior y datos sintéticos:
   una lista vigente, un borrador, tramos, sellado, Cuota 1 y confirmaciones.
   Registrar los valores y estados iniciales y el SHA de cada Worker del ensayo.
2. Ejecutar el Worker anterior contra ese esquema para obtener la referencia.
   En el ensayo del corte, devolver 503 temporalmente para las rutas HTTP de
   Listas y drenar las solicitudes en curso. Incluir las escrituras del importador
   y verificar que las demás rutas no pierdan servicio. Confirmar que 052 mueve
   Cuota 1 y elimina la columna que consulta el Worker anterior. Mantener las
   rutas cerradas durante el cambio de esquema y de Worker.
3. Ejecutar 052 y 053 en la copia. Verificar el traslado fila por fila de Cuota 1,
   el estado de las listas y la ausencia de cambios en Legajos. Probar el Worker
   candidato antes de reabrir, con sesiones de Administración, Gerencia y
   Supervisión. Cubrir lectura, guardado de borrador parcial, publicación válida,
   rechazo de tramos incompletos y alcance por estructura.
4. Ensayar la recuperación con las rutas aún cerradas. Restaurar el esquema y
   los datos iniciales en la copia descartable y verificar el Worker anterior.
   La recuperación con el respaldo previo a 052 sólo es válida antes de admitir
   nuevas escrituras. Volver al Worker anterior requiere un esquema compatible
   con su consulta de Cuota 1. Si el problema permite corregir hacia adelante, comprobar de nuevo
   las rutas protegidas y la integridad antes de reabrir.

Criterio de salida del ensayo: evidencia de los dos estados compatibles, de la
preservación de datos y del paso de recuperación. Coordinar la ventana y el
mecanismo temporal de cierre con el responsable del Worker antes de solicitar
autorización productiva.

## Puente Apps Script para actualización de Listas

El Worker usa el lector directo si `PRICE_SHEETS_BRIDGE_SECRET` está ausente.
Con ese secreto y `PRICE_SHEETS_SPREADSHEET_ID` configurados, **Actualizar**
registra una única corrida activa en PostgreSQL. Administración General ve
Pendiente de ejecución, Actualización en curso y el resultado por marca.
El activador consulta la cola y lee la hoja únicamente si recibe un pedido.
El puente y el lector directo comparten la validación y persistencia versionada.

### Piloto sintético

1. Preparar un Worker HTTPS descartable accesible desde Google y una base
   PostgreSQL/Auth aislada. Configurar un usuario sintético de Administración,
   aplicar las migraciones de Listas hasta `20261211_055_price_sheet_jobs.sql`
   y compilar el candidato. Usar un nombre de Worker y un entorno exclusivos.
2. Crear una planilla sintética con las seis pestañas comerciales y un proyecto
   privado de Apps Script. Copiar `Listas.gs` y `appsscript.json` desde
   `apps-script/price-sheet-bridge`. El operador necesita permiso Lector en la
   planilla y permiso para autorizar `spreadsheets.readonly` y
   `script.external_request`. Habilitar Sheets API para ese proyecto si aplica.
3. Configurar `LISTAS_SHEET_ID`, `LISTAS_INGEST_URL` (ruta
   `/api/price-sheet-bridge`) y `LISTAS_INGEST_SECRET` en las propiedades
   privadas del script. Guardar el mismo secreto sintético de 32 caracteres o
   más como `PRICE_SHEETS_BRIDGE_SECRET` del Worker. Transmitirlo por un canal
   privado. Usar el mismo ID sintético en `PRICE_SHEETS_SPREADSHEET_ID`.
4. Iniciar sesión como Administración, pulsar **Actualizar** y comprobar
   Pendiente. Ejecutar `actualizarListas` en Google. Verificar correlación por
   ID, estado y listas en pantalla. Repetir con los mismos datos y con un error
   de una marca. Comprobar privacidad desde otro rol y en XLSX/PDF.
5. Si corresponde, instalar un activador temporal por reloj como el operador
   del proyecto. Medir clic, respuesta de cola, reclamo, fin de persistencia
   y resultado visible. La cadencia configurada y la demora real de Google se
   registran por separado.
6. Al cerrar, retirar el activador, revocar consentimiento y secreto del piloto,
   y desactivar el Worker y su base descartable. Preservar sólo la evidencia
   sanitizada.

La firma del puente cubre el timestamp en milisegundos, LF y los bytes exactos
del JSON, en HMAC-SHA256 base64url. El reclamo vence tras tres minutos. Un pulso
posterior puede reclamar el mismo trabajo hasta tres intentos. Sólo el reclamo
vigente puede completar y publicar. Un reenvío idéntico recibe el mismo código
sin publicar de nuevo. El estado conserva resultados por marca y mensajes
generales. Las celdas privadas se guardan sólo en la persistencia de Listas.

### Destino elegido: Supabase Edge Function de Listas

La función se llama `ingest-price-sheet`. Recibe el mismo contrato firmado
en `https://<ref-aislado>.supabase.co/functions/v1/ingest-price-sheet`.
El gateway omite la verificación JWT únicamente en esta función. El receptor
verifica HMAC, tamaño y frescura antes de abrir una conexión. El resto de
la aplicación y Scoring conservan sus propias reglas de acceso.

1. Confirmar proyecto descartable y aplicar localmente o en ese proyecto
   autorizado las migraciones de Listas hasta 055. El Worker de prueba y la
   función deben usar la misma base sintética. Dar a un usuario PostgreSQL
   dedicado del receptor acceso a la cola y sólo las operaciones que utiliza
   el escritor en versiones, ítems, tramos y valores de fábrica. Las tablas
   tienen RLS. Validar permisos SQL y políticas explícitas para ese rol
   antes del corte. El arnés local utiliza el dueño de la base descartable.
2. Instalar la función desde el checkout completo mediante Supabase CLI en el
   proyecto confirmado. Los imports relativos reutilizan el receptor y parser
   del repositorio. Configurar en la función `LISTAS_DB_URL`, `LISTAS_SHEET_ID`
   y `LISTAS_INGEST_SECRET` por canal seguro. Usar DSN del pooler de
   transacciones con TLS verificado y un usuario dedicado. Si la configuración
   corporativa usa una CA propia, instalar la CA en el entorno de ejecución.
3. Configurar el Worker aislado con `PRICE_SHEETS_BRIDGE_MODE=edge` y
   `PRICE_SHEETS_SPREADSHEET_ID` de prueba. La cola y el estado se habilitan
   para Administración. Este modo deja 404 en el receptor del Worker.
   La credencial HMAC queda exclusivamente en Apps Script y la función.
4. En el proyecto Apps Script ya instalado, configurar las tres propiedades
   `LISTAS_*` con la hoja sintética y la URL HTTPS de la función. Verificar
   GET 405 y POST sin firma 401 en esa URL antes de autorizar el primer envío.
   Solicitar una actualización en pantalla y ejecutar `actualizarListas`
   manualmente. Medir clic, pendiente, reclamo, persistencia y resultado.
   Probar estado de error, repetición y privacidad por rol antes del corte.
5. Para la conexión oficial posterior, coordinar y autorizar un corte
   separado. Validar el SHA y migraciones en destino, rotar la credencial
   de ingesta, confirmar identidad lectora y usar el ID oficial sólo entonces.
   Activar el modo Edge y verificar disponibilidad y Cuota 1 después del corte.
   Para revertir, retirar activador y modo Edge, revocar la credencial del
   receptor y restaurar la configuración previamente validada. La cola y
   las versiones existentes conservan su historial.

Guías de plataforma
https://supabase.com/docs/guides/functions/connect-to-postgres
https://supabase.com/docs/guides/functions/function-configuration
