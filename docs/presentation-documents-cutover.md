# Corte de Presentaciones con adjuntos y confirmación

Aplicar en orden 20261227193000, 20261227193100 y 20261227193200. Antes del corte, verificar el SHA activo y el ledger. Las tablas y columnas nuevas deben estar ausentes, o corresponder exactamente al paquete si hubo un corte parcial. Verificar que presentation_drafts conserva su clave por operación y RLS, y que la proyección cantada_source ya existe.

Comprobar después del DDL las columnas sales_details y contract_front_pdf, ambas tablas nuevas con RLS, y el alcance de privilegios de service_role. anon y authenticated no deben consultar los adjuntos ni crear eventos directamente. Verificar que los borradores existentes se puedan reabrir y compararlos por recuento antes y después.

Publicar el Worker sólo después del DDL. Con la sesión autorizada comprobar una venta propia, un expediente existente y el listado por cliente. Cualquier escritura real debe corresponder a una operación autorizada.

Para revertir la aplicación, restaurar el Worker previo y conservar los objetos aditivos de base para preservar borradores, documentos y eventos. Si se autorizara revertir también el DDL, verificar primero que los objetos no contengan datos de esta entrega y que ninguna revisión activa dependa de ellos. Retirar en orden inverso las dos tablas de 193200, contract_front_pdf de 193100 y sales_details de 193000. Acordar la operación del ledger con quien ejecute la reversión.

Para la prueba de Docs y Sheets, hace falta una carpeta privada con acceso de edición a copias de las plantillas aprobadas. El acceso debe permitir crear copias, escribir datos sintéticos y exportar PDF. El original se usa exclusivamente como referencia, con permiso de lectura.
