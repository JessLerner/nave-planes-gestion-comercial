# MKT-AUD-03 · Acople de fuentes confirmadas

Referencia técnica 803c630. Contrato ActivityEvent de A6 en 1aaad5e y recordActivity en 857aa68. Conciliar con la base integrada de DEV antes de conectar. Estos adaptadores no registran, leen ni publican datos.

## Contrato

1. El productor autoriza la acción y reconstruye el rol efectivo del actor autenticado y el alcance afectado desde Legajos en la transacción. Nunca usar el cuerpo de la solicitud para autoría, origen, alcance o resultado. El actorId de la evidencia debe coincidir con actor.userId. Si no puede acreditarse el rol al momento del hecho, no reconstruirlo con el rol actual.
2. Entregar sólo columnas proyectadas. Usar UUID estable de la mutación y fecha de servidor en UTC con milisegundos (toISOString). El mismo reintento conserva el UUID. Nunca derivarlo de una persona, venta, nombre, hash de archivo o reloj. Si un reintento crea dos filas distintas, el productor debe resolver su idempotencia antes de conectar.
3. Tras confirmar la mutación y antes del commit en la misma transacción, entregar el evento al escritor de A6 una sola vez. Un rollback debe descartar ambos. Un retorno null excluye la proyección. Sin lecturas retroactivas ni segundo registro. Las descripciones se derivan de módulo y acción en el consumidor.
4. Ambos IDs de alcance nulos implican sólo Administración General y Dirección. Gerencia requiere coincidencia positiva de su estructura autorizada en servidor. Bloquear integración si el lector no aplica esta condición. Supervisión, vendedores y RR. HH. no acceden.

## Matriz de cobertura y exclusiones

| Adaptador | Evidencia y acople pendiente | Exclusiones |
| --- | --- | --- |
| foxImport | fox-leads-import, fox_import_runs.id, created_at, imported_by, stored_rows y summary.via. Automática oficial sólo tras validar autoDay en servidor. Manual requiere origen humano acreditado. | No emitir por repeated, alreadyCovered, fallo, origen desconocido o cliente antiguo sin prueba de modo. No inferir manual por falta de marca. Sin leads ni usuarios Fox. |
| rosterChange | roster_change_log.id, created_at, changed_by para staff_member en roster-batch, bulk-staff y resource-update. Proyectar sólo managerStaffId efectivo, teamId y supervisorStaffId de antes y después. Una transferencia con ambos cambios emite un evento. | Entre gerencias o sin gerencia común, sólo global. Sin motivo, texto libre ni imágenes completas de Legajos. Ediciones sin log quedan pendientes. No duplicar decisiones de revisión ni usar review_token como UUID. |
| staffStatus | staff_status_events.id, created_by y manager_staff_id previo. termination es baja y administrative_correction es modificación. | deactivate-staff puede guardar la fecha efectiva en occurred_at. Exigir instante de servidor de la acción, sin inventar hora histórica. No emitir otra baja desde revisión o lote. |
| accountAudit | access_account_audit.id, actor_id y occurred_at. Invitación crea cuenta, reenvío y cambio de correo pendiente son modificaciones. permissions_updated sólo con fila confirmada. | El esquema admite cambio de permisos pero no se identificó productor independiente en esta referencia. Sin correo, credenciales, lista de permisos ni doble evento por permisos iniciales. |
| priceJob | price_sheet_jobs.id y finished_at al cierre success o error. Actor sistema. El solicitante puede ser un administrador de respaldo. | No contar cola, claim, lease, reintento ni respuesta HTTP como publicación. Un error parcial no invalida versiones confirmadas de otras marcas. |
| pricePublication | price-sheet-sync, price_list_versions.id y published_for_managers_at de cada versión nueva publicada por el servicio. Usar el ID devuelto tras completar la marca sin rollback. | Sin duplicar por detalle ni emitir en unchanged. No guardar hojas, pestañas, hash ni precios. Archivados sin recibo propio quedan pendientes. |
| administrativeDeletion | Sólo DEV A4, autorización administrativa y eliminación efectiva. UUID opaco de la mutación independiente de la operación. A6 descarta rol y resultado al persistir la eliminación. | Sin ID de venta, alcance, estado comercial, motivo, cantidades, importes, referencias recuperables ni valores anteriores. No confundir con anulación o baja. |

Confirmar con DEV el UUID idempotente para eliminaciones y el lector de alcance. Sin esos requisitos no acoplar. La rama aislada necesita el contrato de tipos de A6. Control técnico sobre copia temporal con ambos archivos, sin integrar productores. Reversión mediante git revert del commit de adaptadores y matriz, sin restauración de datos.