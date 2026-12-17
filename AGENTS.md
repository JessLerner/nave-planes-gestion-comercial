# NAVE.Plan — instrucciones para agentes

## Propósito y alcance

NAVE.Plan es una aplicación de gestión comercial y operativa: estructura de personal (Legajos), equipos y vendedores, operaciones, scoring, leads de FoxCRM, anticipos, recursos, listas de precios/circulares, cartera y módulos de RR. HH. Este repositorio contiene la aplicación y sus contratos de persistencia; no asumir que un módulo presente en código esté desplegado o validado en producción.

Trabajar sólo sobre el alcance pedido. Preservar los circuitos existentes y no transformar una propuesta, documentación o migración en una funcionalidad operativa sin autorización.

## Arquitectura comprobada

- Frontend: React 19 + TypeScript + Vite + Tailwind (`src/`).
- API: módulos TypeScript en `api/`, adaptados por `cloudflare/worker.ts` para rutas `/api/*`; el Worker sirve además los activos compilados.
- Persistencia y autenticación: Supabase (PostgreSQL, Auth, Storage, RLS, migraciones y Edge Functions en `supabase/`). El navegador obtiene únicamente la configuración pública mediante `/api/public-config`; no colocar credenciales de servidor en frontend.
- Worker: Cloudflare Workers con Hyperdrive como opción de conexión para las APIs heredadas. No asumir que está desplegado ni que todas las rutas o cambios locales lo están.
- Integración de hojas: Firebase Auth solicita acceso de sólo lectura a Google Drive/Sheets para el extractor (`src/services/extractor/`).

## Estructura del repositorio

- `src/`: interfaz, autenticación, contexto de datos, componentes, servicios y pruebas de frontend/dominio.
- `api/`: handlers de operaciones, nómina, Fox, recursos, precios, sesión y otros datos operativos.
- `cloudflare/worker.ts`: enrutador/adaptador de los handlers API y activos SPA.
- `supabase/migrations/`: fuente de verdad de los cambios de esquema.
- `supabase/functions/`: Edge Functions. `ingest-scoring-sheet` recibe la ingesta autenticada de scoring; `sync-app-control-roster` consume App Control Operaciones en modo lectura.
- `scripts/`: utilidades y pruebas de bootstrap local; no son comandos de producción.
- `docs/`: decisiones, procedimientos y planes. Tratar los planes y checklists como documentación, no como evidencia de despliegue.
- `apps-script/`: código relacionado con Apps Script; confirmar siempre la versión activa antes de modificar una integración externa.
- `public/`: activos estáticos. `dist/`, `.local-supabase/`, `tmp/` y `node_modules/` son artefactos/locales, no fuente de verdad.

## Usuarios, Legajos y estructura comercial

- Los roles de aplicación comprobados son `admin`, `gerente`, `supervisor` y `rrhh`. La asignación procede de `hr_roles.app_role_mapping` y se proyecta a `profiles`.
- `staff_members` (Legajos) y los cargos en `hr_roles` son la fuente de verdad de la nómina y jerarquía. No mantener una segunda estructura desde pantallas, APIs o importadores.
- La migración `20261031_032_legajos_atomic_roster_sync.sql` reconstruye, en la misma transacción, las proyecciones `teams`, `sellers` y el alcance de `profiles` al cambiar Legajos. Los equipos derivan de supervisores activos; los vendedores, de roles que crean registro de vendedor.
- `teams` y `sellers` son proyecciones operativas. `is_sales_team` decide explícitamente si un equipo participa de selectores y circuitos comerciales; no inferirlo de datos históricos.
- El gerente efectivo se resuelve desde la jerarquía de Legajos y permite excepciones manuales explícitas. No sobrescribir excepciones manuales al recalcular jerarquías.
- La condición operativa (activo/inactivo, cargo, responsable y pertenencia a equipo) es distinta del estado administrativo de incorporación, incluyendo Coaching y Alta Definitiva. No habilitar, deshabilitar, proyectar ni conceder permisos comerciales sólo por un estado administrativo sin la regla de negocio y migración correspondientes.

## Autorización y datos sensibles

- La UI no es una frontera de seguridad. Cada handler debe validar el token de Supabase y aplicar alcance del lado servidor.
- Supervisión se limita a su equipo. Gerencia se limita a equipos subordinados a su gerente efectivo. Administración/Dirección (`admin`) y RR. HH. (`rrhh`) sólo tienen alcance global en los circuitos que lo implementan expresamente; verificar cada API y política antes de extenderlo.
- Datos personales, Legajos, documentos de incorporación, DNI, contactos, operaciones y archivos requieren mínimo privilegio, RLS/políticas adecuadas y respuestas API con el mínimo dato necesario. No registrar ni exponer PII, documentos, URLs privadas, secretos ni credenciales en código, pruebas, logs o documentación.
- Las credenciales de servicio y secretos de ingesta son exclusivamente del servidor/entorno. Usar variables de entorno existentes; nunca copiarlas a archivos versionados ni al cliente.

## Integraciones: estado verificable

- **Supabase:** implementado en código para autenticación, datos operativos, migraciones, RLS y Edge Functions. Aplicación remota, políticas actuales y datos reales deben verificarse en el entorno correspondiente.
- **Cloudflare:** NAVE.Plan se sirve desde el Worker `gestioncomercial`. GitHub Pages publica un artefacto distinto y su resultado no acredita la publicación del Worker.
- **FoxCRM:** existen parser de reportes, endpoints, migraciones de snapshots/mapeos y RPC de importación. El mapeo y las sugerencias respetan la estructura; no afirmar sincronización automática o datos actuales sin evidencia del entorno.
- **Google Sheets / Drive:** el extractor solicita scopes de sólo lectura. La Edge Function de scoring guarda una corrida y espejo de filas; la fuente no debe modificarse y sus categorías no se traducen automáticamente a aprobación/rechazo.
- **App Control Operaciones:** existe una Edge Function de lectura que exige vendedores `{ name, active }` y no modifica Parte Diario. La disponibilidad de Apps Script, sus secretos y su programación no están verificados por el repositorio.
- **Listas/circulares y otros módulos:** distinguir siempre código/migraciones existentes de flujos pendientes de validación funcional, autorización y despliegue.

## Migraciones y Supabase local

- Crear migraciones incrementales, ordenadas y revisables en `supabase/migrations/`; no editar ni reordenar migraciones históricas aplicadas.
- No ejecutar migraciones remotas, `supabase link`, `db push`, SQL en producción ni reinicios sin autorización explícita. Nunca ejecutar en producción `20261030_012_reset_roster_foundation.sql`: su propósito histórico es destructivo para la nómina/proyecciones.
- Cuando una validación de migración requiera una base local, `scripts/generate-local-supabase-migrations.mjs` copia las migraciones a `.local-supabase/` y genera un manifiesto. `supabase/migrations/` sigue siendo la fuente de verdad. No versionar valores de `supabase status --output env`.
- Antes de utilizar `NAVE_TEST_DATABASE_URL`, verificar que apunte sólo a `127.0.0.1:54322` o `localhost:54322`. Las pruebas locales deben usar datos sintéticos y revertir sus transacciones.
- No iniciar, detener, reiniciar ni resetear Supabase/Docker salvo que la tarea lo autorice expresamente.

## Comandos disponibles

Usar los comandos correspondientes al cambio. El entorno local y sus servicios son opcionales para una entrega normal.

```powershell
npm run lint                 # tsc --noEmit
npm test                     # node --import tsx --test src/**/*.test.ts
npm run build                # vite build
npm run build:cloudflare     # vite build --base=/
npm run dev                  # servidor local heredado
npm run cf:dev               # Wrangler local
npm run cf:deploy            # build + despliegue Cloudflare (requiere autorización)
node scripts/generate-local-supabase-migrations.mjs
node scripts/verify-local-legajos-schema.mjs
node scripts/run-local-legajos-integration.mjs
node scripts/run-local-resource-update-integration.mjs
```

Los comandos de Supabase local y su secuencia documentada están en `docs/LOCAL_SUPABASE_BOOTSTRAP.md`; no ejecutarlos por defecto. Los glob de pruebas pueden depender del shell: confirmar los archivos ejecutados y reportar cualquier limitación.

## Entrega y publicación de NAVE.Plan

1. Leer el `AGENTS.md` raíz de `origin/main` al iniciar o retomar y revisar estado de Git, rama y HEAD. Consultar la tarea del Panel una vez y reutilizar su evidencia vigente. Preservar el trabajo ajeno. Acotar el cambio al circuito pedido.
2. Resolver el fallo en el punto donde ocurre y verificar el circuito afectado. Para código del Worker o frontend, usar la compilación real de entrega (`npm run build:cloudflare`) o su resultado en CI para la misma revisión. Para documentación, revisar el diff. Usar pruebas aisladas únicamente si un fallo concreto o una migración de riesgo lo requiere. Evitar repetir validaciones acreditadas para la misma revisión y el mismo entorno.
3. Cuando Jesica autorice publicar un cambio identificado, llevar esa revisión a `main` por el flujo del repositorio y completar su publicación en el Worker `gestioncomercial`. La autorización de publicación cubre el commit, push, integración y despliegue necesarios para esa entrega. Confirmar qué revisión y mecanismo están activos en Cloudflare. Si Workers Builds publica desde `main`, seguir esa ejecución hasta su resultado y evitar ejecutar además `npm run cf:deploy`. Si el despliegue es manual, usar ese comando desde la revisión autorizada y limpia. Las migraciones remotas, los cambios de secretos y las operaciones irreversibles requieren autorización específica.
4. Confirmar en Cloudflare la revisión con tráfico y verificar la acción afectada en https://gestioncomercial.naveplan.workers.dev/. Usar comprobaciones de lectura cuando alcancen. Si el circuito requiere una sesión o una escritura real, identificar la validación exacta que falta y usar el acceso y los datos autorizados. La portada o una respuesta HTTP 200 sólo acreditan disponibilidad de esa ruta.
5. Si falla una etapa, identificar el error de compilación, despliegue o ejecución y corregirlo dentro del alcance. Avisar enseguida si falta un acceso o decisión de Jesica y continuar el trabajo independiente. Cerrar la entrega con la revisión activa y el resultado del circuito, o con el bloqueo concreto.

## Panel y continuidad

- El `AGENTS.md` raíz de `main` contiene las reglas vigentes, Git registra el código y PaginaSeguimientoNave registra decisiones, tareas y evidencia. El Panel está en https://nave-plan-seguimiento.dotingsloth1.chatgpt.site/.
- Usar `project_instructions`, `list_tasks` y `get_task` para ubicar el trabajo. Al cierre o ante un bloqueo que requiera intervención, releer la tarea y enviar a `update_task` sólo el cambio necesario con `expectedRevision`. Ante un conflicto, releer y conciliar. Mantener `code`, `test`, `external` y `publication` con evidencia real. Si el Panel falla, continuar el trabajo autorizado y registrar la evidencia cuando vuelva.
- Usar `Completada` con la aceptación verificada, `Para probar` si falta comprobar el circuito y `Bloqueada` si falta una dependencia real. Mantener Scoring independiente, Parte Diario externo hasta su migración validada, hojas privadas sólo desde backend y Mora/cobranza fuera de alcance salvo decisión de Jesica.

## Prioridad de entrega y política de resguardos — decisión 27/11/2026

- **Meta operativa:** priorizar la corrección y publicación de los circuitos autorizados, con verificación en la plataforma real.
- **No repetir trabajo acreditado:** reutilizar pruebas, decisiones y evidencias registradas en Git y el Panel. No abrir auditorías generales, nuevos planes extensos ni rondas adicionales de pruebas sin un cambio funcional o riesgo concreto que lo justifique. Resolver bloqueos puntuales y continuar los frentes independientes.
- **Datos actuales:** la responsable del proyecto declara que, por ahora, los datos actuales de las tablas productivas son reconstruibles o reemplazables y que muchos están desactualizados. No asumir que constituyen una base definitiva ni detener reiteradamente el desarrollo por su conservación. Esto **no** autoriza borrar datos reales, historiales, identidades o secretos sin identificar los efectos y recibir autorización específica.
- **Supabase Free:** el proyecto no dispone de un servicio de respaldo administrado utilizable para esta publicación. No exigir recuperación puntual ni respaldo administrado inexistente como condición de avance. El respaldo lógico del 24/11 ya se generó y se restauró aisladamente con éxito: conservar esa evidencia, sin volver a respaldar el respaldo ni repetir su restauración por rutina.
- **Resguardos proporcionales:** antes de una operación destructiva o irreversible, identificar datos y riesgo real, proponer la salvaguarda mínima adecuada y solicitar decisión puntual si fuera necesaria. Para cambios aditivos o controlados como la migración 051, no imponer un nuevo respaldo completo como requisito automático cuando la responsable haya aceptado explícitamente el riesgo de datos reconstruibles. Mantener preflight de esquema, permisos, autoría, concurrencia y contingencia.
- **Publicación controlada:** la autorización existente para REV-05 comprende exclusivamente el procedimiento aprobado de migración 051, PR #11 y Worker. Revalidar SHA, estado productivo, exclusividad de ventana y automatismos de Workers Builds antes de ejecutar; no confundir un bloqueo de despliegue con la política de respaldos. Verificar sin escrituras sobre empleados reales y registrar resultados en el Panel.
- **Frentes separados:** Listas de Precios genera listas a partir de circulares dentro de NAVE.Plan; Fox aporta mediciones y actualización de datos reales; Parte Diario gestiona ventas cantadas e integración; Presentadas sigue su circuito administrativo. No agrupar estos módulos ni bloquear uno por dependencias ajenas.

## Escalamiento inmediato a la responsable — decisión 28/11/2026

- Si un bloqueo o error puede resolverse más rápida o seguramente con intervención de Jesica (sesión vencida, OAuth, permisos, acceso, archivo faltante, decisión funcional u otro requisito), avisarle inmediatamente al identificarlo, sin agotar reintentos ni improvisar alternativas complejas.
- Comunicar tarea, entorno, error sanitizado, impacto, acción concreta requerida de Jesica y cómo verificar la resolución. No solicitar contraseñas, tokens ni secretos por chat; indicar el flujo oficial de autenticación.
- Registrar el bloqueo y la acción requerida en la tarea correspondiente del Panel. Detener sólo las acciones dependientes y continuar las independientes autorizadas. No repetir intentos idénticos ni abrir auditorías innecesarias; retomar tras confirmar el desbloqueo.
- Aplica a todos los agentes, cuentas y equipos. No sustituye las autorizaciones de producción ni las reglas de seguridad vigentes.
