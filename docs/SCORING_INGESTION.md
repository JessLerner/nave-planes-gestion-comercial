# Ingesta de Scoring

## Consulta REV-12

La consulta de Scoring lee las seis fuentes oficiales desde el backend al abrir la vista o pulsar «Actualizar consulta» mediante GET /api/operational-data?view=scoring. Usa exclusivamente el permiso de Google Sheets de sólo lectura. Requiere una cuenta de servicio lectora y los valores de servidor `SCORING_GOOGLE_EMAIL`, `SCORING_GOOGLE_KEY` y `SCORING_SHEETS_CONFIG`. Este último es un JSON con una entrada por marca: `{brand,id,tabs:[{sheetId,period}]}`. Los IDs se suministran por configuración privada y el período se declara con formato AAAA-MM. Se comprueba que cada pestaña exista y sea visible. Sin configuración se devuelve una consulta vacía con estado `unconfigured`.

La consulta devuelve marca, período, SX y ESTADO literal. Administración (`admin`) tiene alcance global en esta vista. Gerencia y Supervisión sólo reciben filas con coincidencia única de marca y SX en operaciones y un vendedor vinculado a Legajos activos dentro de su equipo efectivo. Los demás roles no reciben filas. Confirmar la cobertura de este vínculo con sesiones de prueba antes de publicar. La vista no deduplica ni reclasifica observaciones.

La vista consulta al abrir, al pulsar «Actualizar consulta» y cinco minutos después de terminar cada lectura mientras la pestaña del navegador está visible. Al salir se cancela la consulta del navegador. El servidor comparte lecturas simultáneas y conserva en memoria la última lectura completa válida hasta 15 minutos para fallos temporales. Cada respuesta vuelve a comprobar el alcance por Legajos. La vista avisa cuando muestra datos desactualizados. Una denegación de Google descarta la copia. Esta recarga de consulta no ejecuta ingestas ni requiere un disparador programado.

Para validar el corte, compartir los seis libros con la cuenta de servicio como lectora y cargar sus credenciales por el gestor de secretos del entorno autorizado. La configuración de libros y pestañas también se entrega por canal privado. No incluir credenciales, IDs privados ni filas en el PR.

- Administración: verificar las seis marcas, SX visible y buscable, estados literales y período.
- Supervisión: comprobar acceso al equipo propio y exclusión de equipo ajeno, SX sin vínculo y coincidencias ambiguas.
- Gerencia: comprobar equipos subordinados, incluida una excepción de gerencia efectiva, y excluir equipos de otra gerencia.
- RR. HH. y otros roles no habilitados: verificar que no reciben filas. Sesión ausente o vencida: verificar rechazo.
- Comprobar el estado de error y recuperación de la recarga con credenciales de prueba. El merge a `main` requiere una ventana autorizada porque esa rama tiene disparadores de publicación.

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
