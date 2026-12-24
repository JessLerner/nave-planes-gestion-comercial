# OP Cantadas sobre v139

La candidata parte de `deb2b9022e8ed86b1d518daf6cbefd6d0a936bd6`, revisión con tráfico en `gestioncomercial` como v139 `b2f40a8e-7924-44cd-9d08-5fb43ad46319` al revisar. No hay publicación ni carga real en esta entrega.

## Fuente y primera sincronización

La app independiente y Parte Diario conservan sus rutas y el contrato v20. OP Cantadas necesita ampliar el productor porque `exportIdVentas` por sí solo no incluye Normal/Ultra, saldo de seña, condición, autorizante ni débito. `Cantadas.gs` es la ampliación de revisión del mismo proyecto vinculado al libro oficial. Se agrega el archivo al proyecto y se incorpora el siguiente despacho dentro de `doPost`, inmediatamente después de obtener `body` y `ss`, dentro del lock que ya existe en v20:

```js
if (['exportCantadas', 'editCantada', 'deleteCantada'].includes(body.action)) {
  return jsonResponse({ status: 'success', data: cantadasProducerAction(ss, body) });
}
```

El nuevo export usa el secreto de lectura existente. Su proyección añade el valor visible original de cada celda, una revisión de fila y el número de fila para resolver incidencias. Conserva cantidades tipadas y UUID del export existente. Un campo ausente queda vacío. DNI se usa en la búsqueda del servidor cuando existe una columna de origen o el operador lo ingresó en el campo combinado. No se agrega a la tabla visible.

La primera ejecución lee ID Ventas en páginas de 750 con una revisión común de todo el libro activo. El límite de 5.000 sigue únicamente en cada respuesta del transporte legado. La nueva lectura comprueba la cardinalidad global y vuelve a empezar en el siguiente ciclo si hay deriva. El cron y ACTUALIZAR usan el mismo RPC y un lock común, sólo confirman un corte completo y conservan los datos anteriores si falla. Ambas aplicaciones convergen por `app_control_operaciones:id_ventas:<uuid>`. Se mantienen los contratos de v20 y v139.

La atribución proviene del alta nativa o de una equivalencia aprobada con fecha y equipo histórico inequívoco. Las filas sin UUID o atribución aparecen en Pendientes de conciliación para Administración General y Dirección. Los conteos del último corte distinguen fuente, conciliadas, pendientes y excluidas con motivo. El traslado mensual que vacía ID Ventas conserva los espejos de operaciones ya conciliadas. El cierre agregado queda a cargo del Agente 3. La detección de completitud debe cotejar el último corte confirmado antes del traslado.

## Edición y baja

- Supervisión consulta por equipo. PRESENTAR y CANCELAR SEÑA son informativos. ANULAR registra el estado y el evento administrativo sin cambiar importes ni el estado comercial de v139. Su bandera sigue apagada durante este corte.
- Administración General y Dirección tienen alcance global. Gerencia consulta y opera únicamente sobre sus equipos. El servidor vuelve a comprobar rol y alcance.
- Edición usa UUID, revisión optimista y secreto separado. Para fecha, vendedor y equipo se exige equivalencia histórica aprobada en la fecha corregida y se valida también el alcance del equipo destino. El RPC acepta reasignación sólo si coincide con la corrección explícita auditada y confirmada en la hoja. El saldo sigue siendo una fórmula de Sheets.
- Eliminación definitiva permanece deshabilitada. Requiere secreto exclusivo y confirmación irreversible. Apps Script localiza un único UUID en ID Ventas, comprueba revisión y registra un marcador mínimo antes de eliminar la fila. Un reintento confirma su eliminación sin tratar el archivo mensual como ausencia probatoria. NAVE.Plan conserva el intento para completar la limpieza de dependencias en una transacción después de la confirmación del productor. Sólo subsisten el dato anti-reingesta por UUID y el evento administrativo con actor y fecha. No se crea una venta caída ni una copia recuperable.
- Los eventos administrativos quedan preparados para el futuro Registro General de Actividad. La interfaz, presencia y consolidación del registro son tareas independientes.

## Corte futuro

1. Revisar la migración aditiva, permisos de Hyperdrive y la extensión Apps Script sobre el productor v20, con las condiciones de retorno de ambos servicios. No reejecutar la migración previa de Parte Diario ya registrada en el ledger remoto.
2. Autorizar el corte, registrar la nueva versión de Apps Script compatible y verificar el export extendido en lectura. Aplicar la migración de OP Cantadas y publicar sólo la candidata integrada. Cotejar bindings, IDs, variables, secretos, runtime y rutas contra v139, incluidos `SCORING_SNAPSHOT_KV` y Hyperdrive. La configuración agrega sólo el cron de cinco minutos.
3. Autorizar el primer lote de origen y habilitar el cron. Conciliar filas, UUID, importes, recibos, atribuciones, rechazos y bajas antes de declarar cobertura. Los UUID históricos faltantes requieren regularización en origen aprobada. Las equivalencias de equipo se acreditan por fecha, no por coincidencia de nombre únicamente.
4. Verificar en NAVE.Plan con roles acordados, comparando los 16 datos con la hoja oficial. Confirmar el buscador, marcas, vista móvil, reportes ajenos y lectura de una venta de cada canal. Edición y baja requieren habilitaciones independientes. Acordar con Dirección la escritura de prueba antes de realizarla.
