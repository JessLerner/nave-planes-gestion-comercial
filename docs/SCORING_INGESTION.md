# Ingesta de Scoring

La hoja fuente se lee, nunca se modifica. Cada importación guarda una corrida y un espejo de la última fila vista en `scoring_source_rows`.

- La clave operativa es `SX`, que equivale a `N° Suscripción` de Parte Diario.
- `CLIENTE` se conserva como control, no como clave única: un reemplazo puede crear una SX nueva para el mismo cliente.
- `ESTADO` se conserva literalmente; para fuentes anteriores sin esa columna se conserva `CATEGORIA`. No se traduce a decisiones internas.
- Las fechas sin año o inválidas y las SX repetidas entre las pestañas seleccionadas requieren revisión antes de enviar cualquier lote. No se infiere el año ni se elige una fila ganadora.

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

## Persistencia: propuesta pendiente de coordinación

La implementación actual inserta la corrida y luego actualiza el espejo mediante llamadas separadas. Un fallo puede dejar una corrida sin filas; el reintento crea otra corrida y el espejo conserva sólo el último valor. Estas limitaciones se reprodujeron con dobles en memoria, no con PostgreSQL. La selección previa del script tampoco garantiza exclusión entre procesos concurrentes.

Propuesta para DEV y Dirección, aún no implementada: una operación transaccional por corrida y marca, con identidad de solicitud estable y huella del contenido. Una repetición idéntica devuelve el resultado guardado; la misma identidad con contenido diferente se rechaza. Validar el conjunto completo y serializar escrituras de la misma marca antes de confirmar conjuntamente corrida, espejo e historial de cambios. Conservar SX y estados literales; no elegir ganador para duplicados ni inferir fechas. La retención del historial y el tratamiento de datos sensibles requieren definición y política explícita antes de producción.

La ingesta actual sólo recibe una pestaña por solicitud y el script divide en lotes. La operación transaccional propuesta debe definir cómo representar toda la selección y sus límites, mantener la identidad en reintentos e impedir que solicitudes parciales o concurrentes se interpreten como una corrida completa. La migración y el contrato de lectura por identidad de Legajos deben coordinarse con DEV; no usar nombres como prueba de pertenencia.

La candidata local `supabase/functions/ingest-scoring-sheet/atomic-batch.ts` valida la selección completa y propone una única frontera de escritura. El handler local acepta `mode: "atomic"`, `requestId`, `brand` y `sheets` con filas y `expectedVersion`, y responde 503 salvo que el entorno habilite explícitamente `SCORING_ATOMIC_ENABLED=true`. Un fallo o ausencia de RPC no vuelve al camino heredado. Esta vía es experimental: no configurar la variable en ningún entorno real ni activarla antes de validar el contrato.

`atomic-store-proposal.sql` es un borrador y **no es una migración**: plantea bloqueo por marca, idempotencia, control de versión e historial. El 10/12/2026 se ejecutó en PostgreSQL 17 descartable sin red con esquema 003 y datos sintéticos: reintento idéntico, conflicto de solicitud, control de versión, historial, SX, rollback ante fecha inválida y privilegios básicos pasaron. Una segunda conexión esperó el bloqueo transaccional de la marca. Las tablas quedaron vacías tras rollback y se retiró el contenedor. Falta probar dos actualizaciones conflictivas reales, revisar retención/PII, compatibilidad y protección frente a escritores heredados antes de generar una migración. El camino heredado conserva las limitaciones anteriores.

El productor local incluye `naveScoringPrepareAtomicRequest_`: construye un lote para la selección completa y exige una versión explícita por SX, incluyendo `null` sólo cuando una lectura autorizada confirme ausencia. Conserva únicamente un ID opaco y una huella en propiedades del script para reutilizar el ID con el mismo contenido; si el contenido cambia mientras hay una solicitud pendiente, se detiene para revisión. No guarda filas ni SX en esas propiedades y no envía el lote. Esta función aún no está conectada al punto de ejecución: DEV debe acordar la lectura autenticada y autorizada de versiones y cómo verificar una respuesta incierta antes de liberar la solicitud pendiente. No borrar la reserva para forzar un reenvío.

## Lista de validación antes de activar

- En PostgreSQL descartable, con datos sintéticos y transacciones revertidas: reintento idéntico, misma identidad con contenido distinto, duplicados entre pestañas y lotes, error intermedio y dos conexiones concurrentes.
- Comprobar que el historial conserve valores anteriores, que no haya corrida parcial y que la última información válida sobreviva a un fallo. Definir retención y alcance antes de cargar datos reales.
- Verificar SX visible y buscable con sesiones autorizadas, denegación por equipo ajeno y resolución de identidad por Legajos; no asignar por nombre de supervisor.
- Confirmar las seis fuentes, selección de pestañas y formatos de fechas; los casos sin año o SX y las colisiones quedan para revisión. No inferir categorías ni Scoring OK sin aprobación.
- Verificar que la lectura de hojas y el circuito de Scoring no modifiquen las fuentes, operaciones, Presentadas, Pacing ni adelantos. Validar servicio y frecuencia por separado antes de autorizar cualquier sincronización real.
