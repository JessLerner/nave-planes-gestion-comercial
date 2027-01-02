# Ensayo de Actualizar listas

Base efectiva: 110f481, descendiente de 7677ada. Usar solamente PostgreSQL 17 sintético en 127.0.0.1:55429, un clúster vacío por ejecución. Aplicar en orden postgres-schema.sql, postgres-entry-schema.sql, 20261211_055_price_sheet_jobs.sql, 20270102000000_price_sheet_backup_receipts.sql y 20270102001000_compare_legacy_price_sheet.sql.

1. El POST de Admin/Dirección reserva el pedido en la cola. El receptor firmado toma ese ID y guarda borradores y lote recuperable en la misma transacción. Una entrega incompatible con el mismo pedido se rechaza. Si algo es indeterminado se revierte todo el borrador del pedido; si no hubo cambios termina sin crear copia.
2. El POST inicial encola. Las consultas de estado iniciadas por el clic verifican una sola copia por vez, conservan el recibo parcial en prepared_batch y muestran n/total. El escritor crea y relee por clave determinista. Una vez verificado el lote completo, PostgreSQL comprueba huellas y bases bajo lock y registra recibos definitivos junto con promoción y estado final. Los bytes transitorios salen del pedido al confirmar o agotar los intentos.

Ejecutar desde la raíz con tsx y estas variables exclusivamente sintéticas:

```powershell
$env:POSTGRES_URL='postgresql://postgres@127.0.0.1:55429/postgres'
$env:CLOUDFLARE_HYPERDRIVE='true'
$env:SUPABASE_URL='https://synthetic.invalid'
$env:SUPABASE_ANON_KEY='synthetic'
$env:PRICE_SHEETS_BRIDGE_MODE='manual-backup'
$env:PRICE_SHEETS_SPREADSHEET_ID='synthetic-sheet'
$env:LISTAS_MANUAL_WEB_APP_URL='https://script.google.com/macros/s/synthetic-reader/exec'
$env:LISTAS_BACKUP_WEB_APP_URL='https://script.google.com/macros/s/synthetic-writer/exec'
$env:LISTAS_READER_HMAC='fixture-reader-'*3
$env:LISTAS_BACKUP_HMAC='fixture-writer-'*3
node --import tsx scripts/fixtures/price-sheet-entry/probar-entry-points.mjs (Get-Location).Path
```

El modo manual-backup debe permanecer apagado fuera del fixture hasta autorizar el corte del esquema, receptor y Worker, y la acción firmada run_listas_draft del lector. El deployment verify-only actual y el lanzador privado permanecen como están.

En el corte XLSX, el escritor recibe un único binario por versión bajo año/mes. El Worker comprueba bytes y reconstruye el snapshot antes de confirmar el recibo. El historial conserva clave, huella de bytes y huella del snapshot. La lectura de .json anteriores sigue disponible. Si se revierte el Worker después de crear archivos XLSX, mantener disponible el escritor compatible con ambos formatos para conservar la capacidad de relectura. El launcher privado aprobado conserva .json en modo verify.
