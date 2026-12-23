# REV-20261108-11 · Parte Diario en v136

Base `9d8436ce08a0b0af1676c0efc414ab4377b89ef4`. Se portó el formulario nativo de `8b82f114` como vista de revisión. La carga permanece deshabilitada para todos los perfiles. Supervisión y Administración pueden ver el formulario. Gerencia y Dirección reciben una indicación para consultar OP Cantadas. RR. HH. queda fuera de la pestaña. La activación de la pestaña conserva montado el módulo de Operaciones de v136.

## Requisitos pendientes para habilitar la carga

- **Confirmación en Sheets.** En `8b82f114`, el alta inserta directamente en `sales_operations`. Su respuesta acredita PostgreSQL. El productor de App Control `apps-script/Codigo.gs`, en cambio, agrega la fila de ID Ventas, ejecuta `SpreadsheetApp.flush()` y devuelve `status: success` con `idVenta`. Para NAVE.Plan falta un adaptador autenticado que confirme ese UUID en la hoja oficial y preserve el formulario ante una respuesta ambigua.
- **Idempotencia entre aplicaciones.** El `Set` de `8b82f114` vive en el navegador. El Apps Script local sí serializa sus altas mediante un lock y coteja UUID, así como suscripción y cliente cuando hay suscripción. Tiene cobertura limitada si dos cargas independientes llegan sin suscripción y con UUID distintos. No hay evidencia de que el mismo productor, el despliegue efectivo y el consumidor de NAVE.Plan compartan identidad para este flujo.
- **Trazabilidad.** El alta del Apps Script no persiste un actor de NAVE.Plan autenticado. El contrato vigente de código no permite acreditar ese actor por separado de supervisor y vendedor. No debe aceptarse un autor declarado por el navegador.
- **Catálogo y organización.** La vista usa la proyección de Legajos de v136 para mostrar el equipo y sus vendedores activos. Falta un catálogo server-side de modelos, precios, orígenes y usado desde la hoja. El GET original devuelve además ventas y no debe reenviarse al navegador. La selección operativa por IDs y su autorización server-side forman parte del adaptador pendiente.
- **OP Cantadas y Pacing.** El importador de v136 consume el UUID como `app_control_operaciones:id_ventas:<uuid>` y exige habilitación y una lista explícita de UUID. Hay que usar ese circuito con una identidad única de origen. Una segunda escritura directa desde el formulario crearía una vía paralela. No se habilitó la ingesta.

## Alcance de la revisión

El diff conserva `api/operations.ts`, el contexto de la aplicación, el Worker, `wrangler.jsonc`, el binding `SCORING_SNAPSHOT_KV`, el código de Scoring, Listas, Pacing, Fox, Legajos y las migraciones de v136. Sólo cambia la navegación para llegar a la vista y se agregan sus componentes. No hay ejecución de rutas, escrituras ni pruebas funcionales locales. Se verifican TypeScript y el build de entrega.
