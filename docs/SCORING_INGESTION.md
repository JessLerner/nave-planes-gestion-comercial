# Scoring en NAVE.Plan

## Consulta REV-12

### Uso y alcance

En Operaciones, abrí Scoring. Buscá por SX, cliente, vendedor, supervisor, modelo, motivos o comentarios. Filtrá por marca, período o estado. El selector unifica mayúsculas, espacios y variantes de género de aprobado, rechazado, anulado y vencido. La tabla conserva el estado que informa la hoja. La tabla muestra fecha, SX, cliente y modelo, marca y período, estado, vendedor, supervisor, motivos y comentarios. «Ver ficha» despliega los campos completos, incluidos número, fabricante, control documental, débito, pago, deuda, ADM, videollamada o selfie y las cuatro columnas de motivos. Renault agrega SCORING OK. El guion indica una celda vacía. Se respeta el formato visible de la fecha.

El lector solicita los valores formateados de A a U en cada pestaña configurada. Sólo transmite los encabezados previstos para estas seis marcas. Los enlaces privados se ocultan y los campos de control documental enmascaran identificadores numéricos largos. Los nombres informados en la hoja sirven para la consulta. La autorización sigue dependiendo de Legajos. Conserva los registros repetidos y los ceros iniciales de la SX. El período corresponde a la pestaña configurada. El estado informado no cambia la aprobación de una operación.

La vista consulta `GET /api/operational-data?view=scoring` al abrir, al pulsar «Actualizar consulta» y cada cinco minutos tras terminar la consulta anterior si la pestaña está visible. La actualización de la pantalla es independiente del envío programado desde Google.

La versión de consulta retira las filas del espejo histórico de la carga general. Si el Worker carece de conexión, muestra «Conexión pendiente». Un error de lectura o una sesión denegada retira las filas. Una copia válida de siete a quince minutos muestra su antigüedad. El receptor exige un secreto de servidor y el almacenamiento temporal dedicado. Mientras falten esos recursos responde 503. La publicación del código deja pendiente el envío de datos.

El servidor exige una coincidencia única de marca y SX con una operación para atribuir una fila a un vendedor activo, su Legajo y un equipo comercial activo. Comprueba el cargo y Legajo activo del usuario de gerencia o supervisión. Las coincidencias por nombre no habilitan acceso. Administración tiene alcance global mediante el perfil `admin`. Toda consulta exige Legajo activo con cargo coincidente, incluida Administración. Si la tabla de operaciones está vacía, Gerencia y Supervisión reciben cero filas aunque existan datos en Sheets. El rol `direccion` separado carece de acceso en esta versión.

### Plan de vinculación de los motivos de rechazo

El catálogo indicado por Dirección es la pestaña «27/10/2026 NUEVO» (gid 1433584886). El relevamiento del 19/12 identifica 47 códigos de rechazo entre las columnas B a E, 19 de anulación en F y 2 de vencimiento en G. Las aprobaciones de A tienen otra estructura. En diciembre se identificaron 31 códigos distintos de rechazo con correspondencia. Hay una celda de segundo motivo sin código reconocible.

1. Configurar el identificador privado del libro en las propiedades del lector. Consultar sólo la pestaña indicada con el permiso de lectura actual. Separar por columna la familia, el código y la descripción textual completa. Actualizar el catálogo al detectar cambios y conservar la última versión válida si falla la lectura.
2. Leer todos los códigos de MOTIVO RECHAZO 1 y 2 en orden, incluso varios en una celda. Normalizar espacios, guiones y mayúsculas sólo para el cruce. Unificar RM- 001 y RM-001. Mantener prefijos y ceros iniciales. Identificar los duplicados entre campos conservando su procedencia.
3. Resolver cada código por coincidencia exacta bajo el mismo alcance de Legajos de la fila. En «Ver ficha» agrupar por motivo de origen y mostrar código, familia y texto íntegro del catálogo. Mantener el texto original. Distinguir una anulación o vencimiento de un rechazo, incluso cuando compartan el mismo número.
4. Mostrar «Sin código identificado», «Código sin catálogo» o «Definición ambigua» según corresponda. Evitar equivalencias por parecido y conservar los fragmentos sin resolver. Ante catálogo desactualizado mostrar la fecha de la última lectura correcta.
5. Verificar la ficha con código único, varios, repetidos, espacios internos, prefijos distintos, texto libre, clave ausente y definiciones duplicadas. Cotejar contra la hoja y comprobar el alcance de cada perfil. Registrar cobertura y casos pendientes sin copiar datos personales.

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

### Aceptación de cobertura después de la primera carga autorizada

Consulta preparada, sin ejecutar. Referencia en `api/operational-data.ts` de `23162a2`. Ejecutar sólo desde un contexto de servidor autorizado con acceso al almacén del Worker y a la base, en transacción de lectura. Usar `readScoringSnapshot(scoringStore)` y posponer si el estado difiere de `available` o falta el arreglo de filas. Enlazar como único parámetro `JSON.stringify(source.rows.map(({brand, subscription_number}) => ({brand, subscription_number})))`. No exportar, interpolar ni registrar filas o parámetros. No hay ruta pública para este control.

Cada fila de la copia cuenta una vez, incluso si se repite una SX. Se informa la primera causa de exclusión para la prueba conjunta. Una fila puede ser visible para un rol aunque falte el otro. Los perfiles indican disponibilidad estructural, sin acreditar sesiones.

```sql
WITH actores AS (
  SELECT DISTINCT a.id, p.role::text AS rol
  FROM public.profiles p
  JOIN public.staff_members a ON a.id = p.staff_member_id AND a.active
  JOIN public.hr_roles h ON h.id = a.role_id AND h.app_role_mapping::text = p.role::text
  WHERE p.role::text IN ('supervisor', 'gerente')
), cobertura AS (
  SELECT g.id AS gerente,
    CASE
      WHEN m.n = 0 THEN 'sin_operacion'
      WHEN m.n > 1 THEN 'operacion_ambigua'
      WHEN s.id IS NULL THEN 'sin_vendedor_activo'
      WHEN v.id IS NULL THEN 'sin_legajo_vendedor_activo'
      WHEN t.id IS NULL THEN 'sin_equipo_comercial_activo'
      WHEN sup.id IS NULL THEN 'sin_supervisor_activo'
      WHEN u.id IS NULL THEN 'sin_perfil_supervision_valido'
      WHEN g.id IS NULL THEN 'sin_gerencia_con_perfil_valido'
      ELSE 'elegible_para_ambos'
    END AS motivo
  FROM jsonb_to_recordset($1::jsonb) AS sr(brand text, subscription_number text)
  CROSS JOIN LATERAL (
    SELECT count(*) AS n,
      CASE WHEN count(*) = 1 THEN (array_agg(o.seller_id))[1] END AS seller_id
    FROM public.sales_operations o
    WHERE lower(translate(trim(o.brand::text), 'Ëë', 'Ee')) =
          lower(translate(sr.brand, 'Ëë', 'Ee'))
      AND o.subscription_number = sr.subscription_number
  ) m
  LEFT JOIN public.sellers s ON s.id = m.seller_id AND s.active
  LEFT JOIN public.staff_members v ON v.id = s.staff_member_id AND v.active
  LEFT JOIN public.teams t ON t.id = s.team_id AND t.active AND t.is_sales_team
  LEFT JOIN public.staff_members sup ON sup.id = t.supervisor_staff_id AND sup.active
  LEFT JOIN actores u ON u.id = sup.id AND u.rol = 'supervisor'
  LEFT JOIN actores g ON g.id = t.manager_staff_id AND g.rol = 'gerente'
)
SELECT coalesce((SELECT jsonb_object_agg(motivo, total)
                 FROM (SELECT motivo, count(*) AS total FROM cobertura GROUP BY motivo) c),
                '{}'::jsonb) AS totales,
       count(DISTINCT gerente) FILTER (WHERE motivo = 'elegible_para_ambos') >= 2
         AS dos_gerencias_elegibles
FROM cobertura;
```

Los motivos ausentes cuentan como cero. Contrastar la suma con el tamaño de la copia. Dos gerencias con equipos y perfiles elegibles son suficientes para elegir casos de contraste en el ensayo conjunto. La visibilidad de cada rol se evalúa por separado y no requiere una segunda gerencia. Para el ensayo conjunto, coordinar sesiones habilitadas de Supervisión y su Gerencia y comprobar la inclusión del equipo propio y la exclusión de otro equipo bajo otra gerencia.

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
