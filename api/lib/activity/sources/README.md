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
## Delta de Avisos e Incorporaciones

| Hecho de servidor | Evidencia canónica | Proyección y límite |
| --- | --- | --- |
| Decisión sobre aviso de baja | staff_departure_notice_decisions.id, decided_by y decided_at, escritos por staff-departure-decisions. | staff-departure-decisions inserta staffNoticeDecision con el UUID de la decisión, actor y hora dentro de la misma transacción. Proyecta sólo avisos/status_change; excluye motivo, notice_id, documentos, telegrama y datos del empleado. El log de Legajos conserva la baja efectiva. |
| Decisión ordinaria de incorporación | incorporation_request_decisions, UUID de decisión, decided_by y decided_at. | Es un paso del expediente. El contrato de A6 en 1aaad5e requiere acordar cómo distinguir Incorporaciones en el catálogo antes de proyectarlo. Nunca derivar un alta de personal de una decisión intermedia. |
| Alta directa de RR. HH. | authorize-direct-hire escribe staff_members, decisión y recibo rrhh_direct_authorized en la misma transacción. | Si se registra la autorización administrativa, usar únicamente incorporation_request_audit.id, actor_id y occurred_at. Suprimir la decisión gemela. Para el alta efectiva conservar una sola fuente en Legajos. |
| Corrección reenviada y borrador eliminado | incorporation_request_audit distingue correction_resubmitted y draft_deleted. | Sólo UUID de mutación, actor, hora y acción. Para borradores privados, condicionar cualquier proyección a política explícita de visibilidad. Excluir request_id, metadata y contenido. |

El productor debe resolver rol efectivo y alcance al confirmar cada hecho. Las políticas que permiten leer el expediente privado requieren una decisión propia antes de mostrar actividad a Gerencia. La matriz queda disponible para conciliación con DEV y A6.


## Propuesta preparada para validación funcional de Dirección

Para decisiones confirmadas de Incorporaciones, proyectar únicamente UUID de la decisión, fecha de servidor, actor autenticado, módulo incorporaciones y acción status_change. No incluir identificadores del expediente o postulante, motivos, documentos ni valores de campos.

Resolver el gerente efectivo del supervisor asignado desde staff_members.effective_manager_staff_id dentro de la misma transacción y guardar ese gerente como alcance del evento. Si no se puede resolver un gerente activo, conservar el evento sólo para alcance global. Si la estructura cambia después de la decisión, el alcance corresponde al gerente efectivo al momento de la decisión. Administración y Dirección conservan lectura global. Gerencia vería sólo eventos cuya asignación coincida con su propio legajo de gerente efectivo. No otorgar acceso al expediente mediante el evento.

Las decisiones de borradores privados y el detalle de las solicitudes no forman parte de esta propuesta. Una autorización de incorporación es una decisión administrativa y no se registra como alta de Legajos. La propuesta requiere agregar incorporaciones al catálogo de módulos y al control de la migración nueva antes de crear productores. No conectar los productores hasta confirmar la visibilidad y semántica con Dirección.
