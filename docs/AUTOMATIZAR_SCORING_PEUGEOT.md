# Automatizar Scoring Peugeot

El archivo `apps-script/sync_scoring_peugeot.gs` contiene una propuesta local para las fuentes actuales. Su despliegue y ejecución no están acreditados por este documento. El piloto también escribe en Supabase y requiere autorización y validación separadas.

## Qué hace

- Lee, pero nunca modifica, el archivo de Scoring configurado.
- Usa una lista explícita de pestañas visibles; detiene el proceso si falta una pestaña o está oculta.
- Sólo envía filas con `FECHA` igual o posterior a `NAVE_SCORING_START_DATE`.
- Conserva los encabezados reales y usa `SX` como clave.
- Revisa todas las pestañas elegidas antes del primer envío. Fechas inválidas o ambiguas, SX repetidas y filas con fecha o estado pero sin SX detienen el envío; informa cantidades y hasta 20 ubicaciones de revisión sin registrar valores personales.
- Envía lotes de hasta 400 filas a `ingest-scoring-sheet`.
- Repetir la sincronización actualiza registros existentes, sin duplicarlos.
- No registra filas, clientes ni credenciales en los logs.

## Configuración propuesta

1. Crear un proyecto Apps Script independiente desde la cuenta que tiene acceso de lectura a la hoja.
2. Pegar `apps-script/sync_scoring_peugeot.gs` y guardar.
3. En **Project Settings → Script properties**, crear:
   - `NAVE_SCORING_INGEST_SECRET`: el mismo valor de `INGEST_SHARED_SECRET` de Supabase. No pegarlo en código ni compartirlo por chat.
   - `NAVE_SCORING_START_DATE`: la primera fecha que debe importar, en formato `YYYY-MM-DD`. Para comenzar en octubre de 2026: `2026-10-01`.
   - `NAVE_SCORING_SHEETS`: lista JSON explícita con nombres exactos de las pestañas visibles aprobadas para el período.
   - `NAVE_SCORING_BRAND` y `NAVE_SCORING_SPREADSHEET_ID`: marca e identificador del libro autorizado; si ambos se omiten se conserva la configuración histórica Peugeot. Usar un proyecto aislado por marca y confirmar la correspondencia antes de activar.

No ejecutar piloto, sincronización ni instalar el disparador hasta validar el circuito aislado y contar con autorización. El espejo conserva sólo el último valor por marca/SX; no constituye historial completo de cambios. El control de duplicados cubre la selección de una ejecución, no solicitudes externas independientes ni concurrencia.

El proyecto de Parte Diario no se toca: este conector se ejecuta por separado.
