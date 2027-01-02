# Guía de desarrollo de NAVE.Plan

El [Panel de seguimiento](https://nave-plan-seguimiento.dotingsloth1.chatgpt.site/) registra responsables, reservas, autorizaciones y evidencia. [AGENTS.md](../AGENTS.md) establece el procedimiento de trabajo. El código de la revisión publicada y la metadata del entorno acreditan qué se ejecuta.

| Área | Fuente de verdad y entrada |
|---|---|
| Pantallas y APIs | React/Vite en `src/`. Cloudflare Worker en `cloudflare/worker.ts` sirve la SPA y adapta los handlers de `api/`. Ver [publicación](MIGRACION_CLOUDFLARE.md). |
| Identidad, jerarquía, calendario | Supabase Auth, `profiles`, Legajos y `hr_roles`; `teams` y `sellers` son proyecciones. El período operativo se resuelve en la API de calendario y sus contratos SQL. Pacing y Objetivos consumen esos contratos. |
| Operaciones y Presentadas | Contratos de Parte Diario/ID Ventas, Operaciones y las rutas de Presentadas del Worker. Para documentos consultar [almacenamiento de plantillas](presentation-template-storage.md) y [generación privada](presentation-private-pdf-generation.md). Confirmar en REV-10/REV-17 el productor, aceptación y vigencias de cada flujo. |
| Google y servicios externos | Extractor con lectura Google mediante Firebase; circuitos de servidor separados para Listas/Drive y Scoring. Ver [Scoring](SCORING_INGESTION.md) y [Fox](FOX_CONNECTOR.md). Las URLs, credenciales, activadores y consentimientos se cotejan por entorno sin copiar valores al repositorio. |
| Persistencia y pruebas | Migraciones incrementales en `supabase/migrations/`, funciones Edge por entorno y fixtures sintéticos. Ver [Supabase local](LOCAL_SUPABASE_BOOTSTRAP.md). Consultar el Panel para evidencia por revisión antes de repetir ensayos. |

## Cómo leer la documentación existente

- **Procedimientos vigentes:** esta guía, `AGENTS.md` y los procedimientos enlazados, contrastados con la revisión y el entorno que se van a usar.
- **Historia y evidencia:** [Estado de Sprint 5](ESTADO_PROYECTO.md), [handoff](HANDOFF_CONTINUIDAD_SPRINT5.md), auditorías fechadas y notas de corte de REV-11, documentos y NAVE-010. Conservan sus fechas, resultados y referencias.
- **Especificaciones y decisiones de su corte:** [plan maestro](plan-maestro/), [objetivos candidatos](OBJETIVOS-CANDIDATO.md), [plan de circulares](PLAN_LISTAS_PRECIOS_CIRCULARES.md) y [mapa de fuentes original](MAPA_DE_FUENTES.md). Contrastarlos con código y Panel antes de adoptar un contrato o procedimiento. Para la actualización manual vigente de Listas y el historial de respaldos, consultar NAVE-010 y REV-16.
- **Trabajo local:** `tmp/`, `dist/`, `node_modules/` y los worktrees son espacios locales. Registrar rama, propósito, dueño y referencia de recuperación; conservar artefactos únicos antes de proponer bajas. Una compilación, exportación o copia de prueba no es fuente de verdad.
