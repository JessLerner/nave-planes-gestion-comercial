# Scoring en NAVE.Plan

## Consulta REV-12

### Uso y alcance

En Operaciones, abrí Scoring. Podés buscar la SX y filtrar por período. La tabla muestra la marca y el ESTADO literal que informa cada hoja. Conserva los registros repetidos y los ceros iniciales de la SX. El período corresponde a la pestaña configurada. El estado informado no cambia la aprobación de una operación.

La vista consulta `GET /api/operational-data?view=scoring` al abrir, al pulsar «Actualizar consulta» y cada cinco minutos tras terminar la consulta anterior si la pestaña está visible. La actualización de la pantalla es independiente del envío programado desde Google.

La versión de consulta retira las filas del espejo histórico de la carga general. Si el Worker carece de conexión, muestra «Conexión pendiente». Un error de lectura o una sesión denegada retira las filas. Una copia válida de siete a quince minutos muestra su antigüedad. El receptor exige un secreto de servidor y el almacenamiento temporal dedicado. Mientras falten esos recursos responde 503. La publicación del código deja pendiente el envío de datos.

El servidor exige una coincidencia única de marca y SX con una operación para atribuir una fila a un vendedor activo, su Legajo y un equipo comercial activo. Comprueba el cargo y Legajo activo del usuario de gerencia o supervisión. Las coincidencias por nombre no habilitan acceso. Administración tiene alcance global mediante el perfil `admin`. El rol `direccion` separado carece de acceso en esta versión.

### Verificación y reversión

Al publicar, contrastar la versión de Cloudflare, el activo principal, la respuesta sin sesión (401) y el receptor deshabilitado (503). Registrar el resultado en REV-12. Con datos autorizados, aplicar los controles siguientes.

- Administración: verificar las seis marcas, SX visible y buscable, estados literales y período.
- Supervisión: comprobar acceso al equipo propio y exclusión de equipo ajeno, SX sin vínculo y coincidencias ambiguas.
- Gerencia: comprobar equipos subordinados, incluida una excepción de gerencia efectiva, y excluir equipos de otra gerencia.
- RR. HH. y otros roles no habilitados: verificar que no reciben filas. Sesión ausente o vencida: verificar rechazo.
- Comprobar el estado de error y recuperación de la recarga con credenciales de prueba. El merge a `main` requiere una ventana autorizada porque esa rama tiene disparadores de publicación.

Ante una falla, detener los envíos si están activos y restaurar la versión previa de gestioncomercial mediante Cloudflare. Para esta publicación, la referencia previa al corte es `3e271f1e-2359-4672-b875-7f1a6f3e4157`. Confirmar la versión vigente antes de revertir y conservar cualquier publicación posterior. Corregir o revertir el cambio en main antes de volver a compilar. La consulta no requiere migraciones.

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

El código de `apps-script/scoring-reader/` consulta seis libros por Google Sheets REST con scope de sólo lectura. Envía SX y ESTADO literal, marca y período al receptor autenticado del Worker cada cinco minutos. El receptor guarda una copia temporal en un KV dedicado y la consulta autenticada existente sigue aplicando el alcance por Legajos. KV puede tardar en reflejar una actualización entre regiones. La copia se marca desactualizada a los siete minutos y deja de servirse a los quince. Las contraseñas y el contenido de filas quedan fuera del registro de ejecución.

**Preparar, con el envío deshabilitado**

1. La persona que administra el proyecto Google confirma el código activo, el propietario y los disparadores anteriores. Validar primero en un proyecto candidato separado bajo la identidad lectora DEV para preservar el circuito Peugeot. Copiar el código y el manifiesto, y habilitar Google Sheets API en el proyecto de Google Cloud asociado si aún no está habilitada.
2. En Propiedades del script, cargar `SCORING_READER_EMAIL` con la identidad DEV verificada, `SCORING_ENABLED=false`, y `SCORING_TABS` como objeto con las seis claves de marca del código. Cada valor tiene la forma `{id,tabs:[{sheetId,period}]}` con el ID del libro oficial, los gids visibles aprobados y mes AAAA-MM. Confirmar el período con la fuente si el título carece de año.
3. Desde la cuenta lectora ejecutar `verificarMetadatosScoring` y autorizar los scopes del manifiesto. Debe devolver seis marcas, cantidad de pestañas y verificación de encabezados. Sólo lee metadatos y encabezados. No necesita receptor ni token compartido.
4. En el entorno autorizado, enlazar un KV dedicado como `SCORING_SNAPSHOT_KV`. Generar un secreto de alta entropía y cargarlo como `SCORING_SNAPSHOT_SECRET` en el Worker y en las Propiedades del script por canal seguro. Restringir editores del proyecto. Configurar `SCORING_RECEIVER_URL` con la URL HTTPS de ese Worker terminada en `/api/internal/scoring-snapshot`. No crear despliegue de web app.

**Activar sólo con autorización para el entorno**

La misma cuenta DEV ejecuta `instalarTriggerScoring` con el envío aún deshabilitado y confirma un solo trigger de `refrescarScoring`. Luego cambia `SCORING_ENABLED` a `true`. Verificar recepción HTTP 204, marca de actualización y checklist anterior por rol. Para detener envíos cambiar la propiedad a `false`. Los disparadores legados requieren verificación de sus dueños, ya que cada cuenta sólo ve los que creó. Mantener el circuito legado fuera de esta prueba.

### Vigencia de sesión al entregar Scoring

Para view=scoring el Worker y el handler consultan Auth con el token recibido.
Cuando hay filas, el handler vuelve a consultar /auth/v1/user justo antes de
responder y exige la misma identidad. Esto agrega una petición secuencial
por respuesta con filas (tres en total vía Worker), con latencia y consumo
de cuota adicionales. Cada llamada tiene un límite de cinco segundos.
401/403 deniegan acceso. Un cambio de identidad produce 401. Ante fallo de
red, timeout, 429, respuesta inválida o error del servicio se devuelve 503
sin datos. No hay reintentos ni cambios en permisos.

La comprobación refleja la respuesta de Auth en ese instante. No garantiza
detección inmediata de una revocación silenciosa, no relee el rol ni elimina
filas ya visibles sin evento o nueva consulta. Validar con sesiones de prueba
la revocación con JWT aún vigente y el tiempo hasta el rechazo efectivo.
Prueba local con Auth, PostgreSQL y KV simulados mediante
`node --import tsx --test api/lib/scoring-final-auth.test.ts`.
