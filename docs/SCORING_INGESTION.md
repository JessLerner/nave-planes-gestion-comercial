# Scoring en NAVE.Plan

## Consulta REV-12

### Uso y alcance

En Operaciones, abrí Scoring. Buscá por SX, cliente, vendedor, supervisor, modelo, motivos o comentarios. Filtrá por marca, período o estado. El selector unifica mayúsculas, espacios y variantes de género de aprobado, rechazado, anulado y vencido. La tabla conserva el estado que informa la hoja. La tabla muestra fecha, SX, cliente y modelo, marca y período, estado, vendedor, supervisor, motivos y comentarios. «Ver ficha» despliega los campos completos, incluidos número, fabricante, control documental, débito, pago, deuda, ADM, videollamada o selfie y las cuatro columnas de motivos. Renault agrega SCORING OK. El guion indica una celda vacía. Se respeta el formato visible de la fecha.

El lector solicita los valores formateados de A a U en cada pestaña configurada. Sólo transmite los encabezados previstos para estas seis marcas. Los enlaces privados se ocultan y los campos de control documental enmascaran identificadores numéricos largos. Los nombres informados en la hoja sirven para la consulta. La autorización sigue dependiendo de Legajos. Conserva los registros repetidos y los ceros iniciales de la SX. El período corresponde a la pestaña configurada. El estado informado no cambia la aprobación de una operación.

La vista consulta `GET /api/operational-data?view=scoring` al abrir, al pulsar «Actualizar consulta» y cada cinco minutos tras terminar la consulta anterior si la pestaña está visible. La actualización de la pantalla es independiente del envío programado desde Google.

La versión de consulta retira las filas del espejo histórico de la carga general. Si el Worker carece de conexión, muestra «Conexión pendiente». Un error de lectura o una sesión denegada retira las filas. Una copia válida de siete a quince minutos muestra su antigüedad. El receptor exige un secreto de servidor y el almacenamiento temporal dedicado. Mientras falten esos recursos responde 503. La publicación del código deja pendiente el envío de datos.

El servidor compara VENDEDOR con toda la nómina de Legajos. Acepta el nombre completo o dos palabras completas distintas en cualquier orden cuando corresponden a un único Legajo. Normaliza espacios, comas, mayúsculas y acentos, y conserva la ñ. Excluye coincidencias de una sola palabra y homónimos incluso si otro Legajo está inactivo o pertenece a otro equipo. Ni SUPERVISOR de la hoja ni la marca y SX otorgan acceso.

El Legajo del vendedor y su proyección en sellers deben estar activos. Supervisión ve su equipo comercial activo y Gerencia los equipos de los que es responsable efectivo, incluidas excepciones vigentes. Se evalúa la asignación actual en cada consulta, también para períodos anteriores. El usuario debe tener un perfil vinculado a un Legajo activo con cargo coincidente. Administración General y Dirección tienen lectura global de Scoring, incluidas las filas sin identificar, sus fichas, motivos y filtros. Dirección requiere el rol `direccion` coincidente en el perfil y el cargo activo de Legajos. Sólo recibe un indicador para filtrar los pendientes. Sólo Administración General recibe opciones y claves para vincular o desvincular. RR. HH. no recibe filas.

### Vínculo manual de Administración General

En Scoring, usar «Sin vincular», abrir «Ver ficha», comprobar el vendedor original y elegir el Legajo y cargo correctos. Revisar la confirmación antes de pulsar «Vincular esta SX». Los vínculos se limitan a la combinación de marca, período, SX y texto del vendedor. Otra SX con el mismo nombre se revisa por separado. No se crean cuentas ni se modifican las hojas.

Vincular a un vendedor da visibilidad a su supervisor y gerente efectivos. Vincular a un supervisor da visibilidad a ese supervisor y a su gerente. Vincular directamente a un gerente sólo agrega a ese gerente. Administración mantiene su acceso. Si el destino deja de estar habilitado, revisar la ficha desde la lista general. «Desvincular» devuelve la ficha al criterio automático. Las decisiones quedan registradas en `seller_source_alias_approvals` bajo la fuente `scoring`, con autor, fecha y revisión. Ante una confirmación simultánea, recargar antes de decidir otra vez.

### Equivalencias de rechazo en «Ver ficha»

Preparadas para el lector existente. Antes de publicar, comparar el proyecto activo con `apps-script/scoring-reader/Code.gs`. Usar la propiedad privada `SCORING_REJECTIONS_BOOK_ID` para el ID del libro oficial. El mismo ciclo de cinco minutos consulta en lectura la pestaña «27/10/2026 NUEVO» por gid 1433584886, rango B3:E. No crear disparadores, tablas ni servicios. Confirmar que la identidad del lector tiene acceso al catálogo.

El receptor admite copias anteriores. Guarda el diccionario en la misma copia temporal. La consulta sólo resuelve los códigos después del filtro de Legajos y la validación de sesión. El navegador recibe las equivalencias de las filas autorizadas. Se conservan los campos originales. Sólo se interpretan MOTIVO RECHAZO 1 y 2, en orden y por separado. Se toleran diferencias de espacios, guiones, mayúsculas, ceros iniciales y códigos contiguos. No se elige entre descripciones contradictorias. Los valores sin equivalencia se muestran con su texto original y un aviso. Los campos vacíos se omiten.

Si falla el catálogo, continúa la lectura de las seis marcas sin equivalencias. Para habilitar tras autorización, publicar primero el receptor y la interfaz compatibles, luego configurar el lector existente y comprobar la siguiente actualización en una sesión autorizada. Para desactivar el cruce, retirar sólo la propiedad del catálogo y esperar la siguiente copia.

Validación previa del 19/12/2026 sobre la copia real de Scoring, sin escritura. Las 47 descripciones coincidieron con la hoja. De 138 registros, 69 tenían motivos y 12 tenían ambos campos. Se resolvieron 153 apariciones de 31 códigos distintos. Una celda sin código reconocible conservó el original. Pendiente comprobar la versión integrada en una sesión de plataforma.

### Verificación y reversión

Al publicar, contrastar la versión de Cloudflare, el activo principal, la respuesta sin sesión (401) y el receptor deshabilitado (503). Registrar el resultado en REV-12. Con datos autorizados, aplicar los controles siguientes.

- Administración: verificar las seis marcas, SX visible y buscable, estados literales y período.
- Supervisión: comprobar acceso al equipo propio y exclusión de equipo ajeno, SX sin vínculo y coincidencias ambiguas.
- Gerencia: comprobar equipos subordinados, incluida una excepción de gerencia efectiva, y excluir equipos de otra gerencia.
- RR. HH. y otros roles no habilitados: verificar que no reciben filas. Sesión ausente o vencida: verificar rechazo.
- Comprobar el estado de error y recuperación de la recarga con credenciales de prueba. El merge a `main` requiere una ventana autorizada porque esa rama tiene disparadores de publicación.

Ante una falla, detener los envíos si están activos y restaurar la versión previa de gestioncomercial mediante Cloudflare. La versión previa al PR #28 fue `b6355e06-272b-493d-808c-06649c69847c`. Para volver a la vista publicada con la recepción desactivada, la versión previa a la conexión de KV es `4c04c44b-9f77-4a48-92b3-5b26ea610696`. Confirmar la versión vigente antes de revertir y conservar cualquier publicación posterior. Corregir o revertir el cambio en main antes de volver a compilar. La consulta no requiere migraciones.

## Ingesta histórica independiente

La hoja fuente se lee, nunca se modifica. Cada importación guarda una corrida y un espejo de la última fila vista en `scoring_source_rows`.

- La clave operativa es `SX`, que equivale a `N° Suscripción` de Parte Diario.
- `CLIENTE` se conserva como control, no como clave única: un reemplazo puede crear una SX nueva para el mismo cliente.
- `CATEGORIA` no se traduce automáticamente a aprobado/rechazado hasta validar sus valores con Administración.

## Puente seguro

El extractor debe enviar solamente filas que haya leído de una hoja visible y autenticada a la Edge Function `ingest-scoring-sheet`. El cuerpo es:

```json
{
  "brand": "Peugeot",
  "sourceUrl": "https://docs.google.com/spreadsheets/d/...",
  "sheetName": "Nombre real de la pestaña",
  "rows": [{ "SX": "...", "CLIENTE": "..." }]
}
```

Debe incluir el encabezado `x-ingest-secret` con el secreto configurado en Supabase. La clave de servicio de Supabase nunca va en la extensión ni en el navegador.

## Conexión de las seis hojas mediante Apps Script

El código de `apps-script/scoring-reader/` consulta seis libros por Google Sheets REST con scope de sólo lectura. Envía SX, ESTADO literal, marca, período y los campos de la ficha al receptor autenticado del Worker cada cinco minutos. El receptor guarda una copia temporal en un KV dedicado y la consulta autenticada existente sigue aplicando el alcance por Legajos. KV puede tardar en reflejar una actualización entre regiones. La copia se marca desactualizada a los siete minutos y deja de servirse a los quince. Las contraseñas y el contenido de filas quedan fuera del registro de ejecución.

**Preparar, con el envío deshabilitado**

1. La persona que administra el proyecto Google confirma el código activo, el propietario y los disparadores anteriores. Validar primero en un proyecto candidato separado bajo la identidad lectora DEV para preservar el circuito Peugeot. Copiar el código y el manifiesto, y habilitar Google Sheets API en el proyecto de Google Cloud asociado si aún no está habilitada.
2. En Propiedades del script, cargar `SCORING_READER_EMAIL` con la identidad DEV verificada, `SCORING_ENABLED=false`, y `SCORING_TABS` como objeto con las seis claves de marca del código. Cada valor tiene la forma `{id,tabs:[{sheetId,period}]}` con el ID del libro oficial, los gids visibles aprobados y mes AAAA-MM. Confirmar el período con la fuente si el título carece de año.
3. Desde la cuenta lectora ejecutar `verificarMetadatosScoring` y autorizar los scopes del manifiesto. Debe devolver seis marcas, cantidad de pestañas y verificación de encabezados. Sólo lee metadatos y encabezados. No necesita receptor ni token compartido.
4. Con los envíos deshabilitados, ejecutar `prepararReceptorScoring` como cuenta lectora. La función fija el destino HTTPS de NAVE.Plan y genera una credencial aleatoria en Propiedades del script si aún no existe. Sólo el verificador SHA-256 se configura en Cloudflare como secreto `SCORING_SNAPSHOT_SHA256`. Restringir los editores del proyecto. El valor del verificador por sí solo se rechaza como credencial de envío.
5. El Worker usa el espacio KV dedicado `SCORING_SNAPSHOT_KV` declarado en `wrangler.jsonc`. Comprobar que la ruta rechace una solicitud sin credencial con 401 y que la consulta de usuario sin sesión también devuelva 401. El receptor descarta el lote si falla la validación y conserva la copia anterior hasta su vencimiento.
6. Para el cambio de mes actualizar `SCORING_TABS` con los identificadores visibles y períodos confirmados de las seis marcas. Ejecutar la prueba de metadatos antes de reanudar. La selección es explícita y no cambia por calendario.

**Activar sólo con autorización para el entorno**

La cuenta DEV ejecuta `activarScoring` una vez. La función instala o reutiliza el disparador de `refrescarScoring`, habilita el envío y realiza la primera lectura. Si esa lectura falla, devuelve `SCORING_ENABLED` a `false`. Verificar un único disparador, una ejecución automática posterior y el avance de la hora en la copia privada. Ante un error ejecutar `pausarScoring`. El disparador se conserva y las siguientes ejecuciones salen antes de consultar Google. La copia expira a los quince minutos. Los disparadores de otros proyectos se gestionan por separado.

### Alcance comprobado el 18/12/2026

La consulta de control en producción usó 102 vendedores activos y dos casos sintéticos, uno sin vínculo y otro ambiguo. No se insertaron operaciones. Administración recibió 104 casos, Gerencia 34 y Supervisión 17. Contaduría y el rol separado de Dirección quedaron sin filas. Las 520 comparaciones coincidieron con la jerarquía. Esta validación cubre el filtro SQL con Legajos vigentes. Las sesiones de usuario se comprueban por separado. Al momento del control había cero operaciones en la tabla de atribución, por lo que las filas reales sólo resultan visibles para Administración hasta acreditar la relación entre marca, SX y vendedor.

### Control de cobertura por vendedor

El control histórico de marca y SX se conserva en el commit `b3d9145`. Para el alcance por vendedor, verificar por separado la coincidencia única de Legajos, la existencia de proyección vendedora activa, el equipo comercial activo y el perfil de cada responsable. Contar únicamente totales. Una persona asignada en la estructura puede carecer de perfil de acceso.

En dos equipos de distinta gerencia comprobar inclusión y exclusión con sesiones autorizadas. La existencia de dos gerencias sólo facilita el contraste. No es condición de acceso individual. Probar la misma SX con vendedores diferentes, dos homónimos de equipos distintos, un vendedor sin vínculo y un cambio de equipo. La ficha y los motivos deben quedar restringidos junto con la fila. Para revertir el cambio de alcance, restaurar el handler de `3abddaa` preservando modificaciones posteriores. No modificar las hojas ni el disparador.

### Vigencia de sesión al entregar Scoring

Para view=scoring el Worker y el handler consultan Auth con el token recibido.
Cuando hay filas, el handler vuelve a consultar /auth/v1/user justo antes de
responder y exige la misma identidad. Esto agrega una petición secuencial
por respuesta con filas (tres en total vía Worker), con latencia y consumo
de cuota adicionales. Cada llamada tiene un límite de cinco segundos.
Las redirecciones de Auth se rechazan sin reenviar el token. Con la fecha de compatibilidad del Worker se usa `redirect: manual` y se exige HTTP 200. 401/403 deniegan acceso. Un cambio de identidad produce 401. Ante fallo de
red, timeout, 429, respuesta inválida o error del servicio se devuelve 503
sin datos. No hay reintentos ni cambios en permisos.

La comprobación refleja la respuesta de Auth en ese instante. No garantiza
detección inmediata de una revocación silenciosa, no relee el rol ni elimina
filas ya visibles sin evento o nueva consulta. Validar con sesiones de prueba
la revocación con JWT aún vigente y el tiempo hasta el rechazo efectivo.
Prueba local con Auth, PostgreSQL y KV simulados mediante
`node --import tsx --test api/lib/scoring-final-auth.test.ts`.
