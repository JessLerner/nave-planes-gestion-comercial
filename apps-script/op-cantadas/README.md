# OP Cantadas sobre v139

La candidata parte de `deb2b9022e8ed86b1d518daf6cbefd6d0a936bd6`, revisión con tráfico en `gestioncomercial` como v139 `b2f40a8e-7924-44cd-9d08-5fb43ad46319` al revisar. No hay publicación ni carga real en esta entrega.

## Fuente y primera sincronización

La app independiente y Parte Diario conservan sus rutas y el contrato v20. OP Cantadas necesita ampliar el productor porque `exportIdVentas` por sí solo no incluye Normal/Ultra, saldo de seña, condición, autorizante ni débito. `Cantadas.gs` es la ampliación de revisión del mismo proyecto vinculado al libro oficial. Se agrega el archivo al proyecto y se incorpora el siguiente despacho dentro de `doPost`, inmediatamente después de obtener `body` y `ss`, dentro del lock que ya existe en v20:

```js
if (body.action === 'exportCantadas' || body.action === 'editCantada') {
  return jsonResponse({ status: 'success', data: cantadasProducerAction(ss, body) });
}
```

El nuevo export usa el secreto de lectura existente. Su proyección añade el valor visible original de cada celda, una revisión de fila y el número de fila para resolver incidencias. Conserva cantidades tipadas y UUID del export existente. Un campo ausente queda vacío. DNI se usa en la búsqueda del servidor cuando existe una columna de origen o el operador lo ingresó en el campo combinado. No se agrega a la tabla visible.

La primera ejecución del cron lee la hoja completa y pasa las filas al mismo RPC `finish_app_control_sales`. Las sucesivas cada cinco minutos omiten las filas cuya revisión ya está acreditada y reconsideran las que tienen una incidencia. Ambas aplicaciones convergen por `app_control_operaciones:id_ventas:<uuid>`. El cron queda inactivo sin `NAVE_CANTADAS_SYNC_ENABLED=true`. El manual por lote, el alta directa de v139 y sus recibos conservan sus contratos. El límite contractual del export actual es 5.000 filas.

El importador usa la atribución capturada por Parte Diario para los UUID ya vinculados. Las filas nuevas provenientes del canal independiente requieren una equivalencia aprobada con fecha y un equipo histórico inequívoco. La revisión de alias de Legajos y las decisiones fechadas de `seller_source_review_decisions` son las fuentes autorizadas. Las filas sin UUID, con colisiones o sin equipo acreditado quedan registradas por fila y motivo en **Conciliación de ventas**. No se imputan al equipo actual como sustituto. Hasta resolver estas filas, la cobertura conciliada puede ser inferior a la cantidad de filas del libro.

## Edición y baja

- Supervisión consulta por equipo. PRESENTAR abre sólo el cuadro informativo pendiente de definición. Se conserva el módulo separado de Presentadas.
- Administración General y Dirección tienen alcance global. Gerencia consulta y opera únicamente sobre sus equipos. El servidor vuelve a comprobar rol y alcance.
- Edición usa UUID, revisión de fila y un secreto de escritura separado (`NAVE_CANTADAS_WRITE_TOKEN` en Apps Script y Worker). El productor comprueba la versión y duplicados dentro del lock, conserva fórmulas y hace una escritura de fila seguida de `flush`. El servidor registra actor, instante, valor previo, solicitud y resultado verificado por recibo. La fecha y la atribución histórica requieren un procedimiento separado de corrección. El saldo sigue siendo el valor de la fórmula de la hoja. Habilitación futura mediante `NAVE_CANTADAS_EDIT_ENABLED=true`.
- Propuesta para eliminación, pendiente de autorización específica. Baja lógica por UUID en PostgreSQL con confirmación y auditoría. Conserva la fila original de Sheets, deja la operación en estado caído para Pacing y excluye el registro del selector de Presentadas. El importador conserva la baja ante nuevas lecturas. La bandera `NAVE_CANTADAS_DELETE_ENABLED` viene apagada. Antes de habilitar, acordar revisión y eventual reversión de la baja por rol autorizado. No se implementa borrado físico de la hoja.

## Corte futuro

1. Revisar la migración aditiva, permisos de Hyperdrive y la extensión Apps Script sobre el productor v20, con las condiciones de retorno de ambos servicios. No reejecutar la migración previa de Parte Diario ya registrada en el ledger remoto.
2. Autorizar el corte, registrar la nueva versión de Apps Script compatible y verificar el export extendido en lectura. Aplicar la migración de OP Cantadas y publicar sólo la candidata integrada. Cotejar bindings, IDs, variables, secretos, runtime y rutas contra v139, incluidos `SCORING_SNAPSHOT_KV` y Hyperdrive. La configuración agrega sólo el cron de cinco minutos.
3. Autorizar el primer lote de origen y habilitar el cron. Conciliar filas, UUID, importes, recibos, atribuciones, rechazos y bajas antes de declarar cobertura. Los UUID históricos faltantes requieren regularización en origen aprobada. Las equivalencias de equipo se acreditan por fecha, no por coincidencia de nombre únicamente.
4. Verificar en NAVE.Plan con roles acordados, comparando los 16 datos con la hoja oficial. Confirmar el buscador, marcas, vista móvil, reportes ajenos y lectura de una venta de cada canal. Edición y baja requieren habilitaciones independientes. Acordar con Dirección la escritura de prueba antes de realizarla.
