import { preserveName, referenceGroups, type ReferenceGroup } from './roster-groups';
import type { Role, SheetRow } from './roster-preview';

export type BatchRow = SheetRow & { status: string; coaching: boolean };
export type BatchMember = {
  id: string; name: string; dni: string | null; legajo: string | null; nomina: string | null;
  active: boolean; role: string; area: string; parent: string | null; manager: string | null;
  manual: boolean; coaching: boolean; freelance: boolean; linked: boolean; protected: boolean; team: string | null;
  incomplete: string | null; ownTeamSales: boolean; revision: string; notice?: boolean;
};
type Finding = { line?: number; message: string };
export type BatchSummary = {
  hires: number; updates: number; reactivations: number; departures: number;
  unchanged: number; protected: number; excluded: number; errors: Finding[]; incomplete: Finding[];
};
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ').trim();
const identity = (value?: string | null) => {
  const original = (value ?? '').trim();
  return /^[\d.\s]+$/.test(original) ? original.replace(/[.\s]/g, '') : original;
};
const legajoKey = (company?: string | null, legajo?: string | null) =>
  legajo && normalize(legajo) !== 'COACHING' ? normalize(company ?? '') + ':' + legajo.trim().toUpperCase() : '';
const sellerWithReports = 'Figura como responsable en el archivo, pero su cargo es Vendedor.';
const isManager = (role?: Role) => ['gerente', 'admin', 'direccion'].includes(role?.mapping ?? '');

type Candidate = { key: string; name: string; dni: string; legajo: string | null; role?: Role };
function resolveReference(label: string, candidates: Candidate[]) {
  const normalized = normalize(label);
  const suffix = normalized.match(/(?: (?:NP )?(LEG(?:AJO)?|COA(?:CHING)?)|) (\d+)$/);
  const name = suffix ? normalized.slice(0, suffix.index).trim() : normalized;
  const tokens = name.split(' ').filter(Boolean);
  if (tokens.length < 2) return undefined;
  const eligible = candidates.filter(person => !suffix || (suffix[1]?.startsWith('LEG')
    ? String(person.legajo) === suffix[2] : person.dni === suffix[2] || (!suffix[1] && String(person.legajo) === suffix[2])));
  const exact = eligible.filter(person => normalize(person.name) === name);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const sorted = (values: string[]) => [...values].sort().join(' ');
  const reordered = eligible.filter(person => sorted(normalize(person.name).split(' ')) === sorted(tokens));
  if (reordered.length) return reordered.length === 1 ? reordered[0] : undefined;
  return undefined;
}

export function planRosterBatch(rows: BatchRow[], members: BatchMember[], roles: Role[]) {
  const summary: BatchSummary = { hires: 0, updates: 0, reactivations: 0, departures: 0,
    unchanged: 0, protected: 0, excluded: 0, errors: [], incomplete: [] };
  const issue = (message: string, line?: number) => summary.errors.push({ line, message });
  const roster = rows.filter(row => normalize(row.nomina) !== 'CONVENCIONAL');
  summary.excluded = rows.length - roster.length;
  if (!roster.length) issue('La planilla debe incluir al menos un Legajo dentro del alcance.');
  const present = new Set(rows.map(row => identity(row.dni)).filter(Boolean));
  const roleById = new Map(roles.map(role => [role.id, role]));
  const unresolved: {field:ReferenceGroup['field'];row:BatchRow}[] = [];
  const entries = roster.flatMap(input => {
    const row = {...input};
    const dni = identity(row.dni);
    const matches = members.filter(member => dni && identity(member.dni) === dni);
    const member = matches[0];
    if (matches.length === 1) {
      row.name = preserveName(member.name, row.name);
      if (member.nomina && normalize(row.nomina) === normalize(member.nomina)) row.nomina = member.nomina;
    }
    if (!dni || (!member && !/^\d{7,8}$/.test(dni))) {
      issue('Identificación «' + row.dni + '»: no coincide con un Legajo existente y no tiene formato de DNI argentino. Se requiere definir el tipo y país emisor para incorporarla.', row.line);
    }
    else if (rows.filter(other => identity(other.dni) === dni).length > 1) issue('DNI duplicado en el archivo.', row.line);
    else if (matches.length > 1) issue('DNI ambiguo en Legajos.', row.line);
    if (matches.some(m => normalize(m.nomina ?? '') === 'CONVENCIONAL')) issue('Identidad fuera del alcance.', row.line);
    if (!row.nomina.trim()) issue('Falta la modalidad contractual.', row.line);
    if (!row.name.trim()) issue('Falta el nombre.', row.line);
    if (!member && members.some(m => normalize(m.name) === normalize(row.name))) {
      issue('El nombre coincide con un Legajo de otro DNI. Revisá qué identidad corresponde.', row.line);
    }
    if (normalize(row.status) !== 'ACTIVO') issue('ESTADO debe ser ACTIVO en la nómina vigente.', row.line);
    const reasons = new Set<string>();
    const category = normalize(row.category);
    const found = new Map(roles.filter(role => category && (
      normalize(role.name) === category || normalize(role.alias ?? '') === category ||
      (category === 'ADMINISTRACION GENERAL' && normalize(role.name) === 'ADMINISTRADOR GENERAL')
    )).map(role => [role.id, role]));
    const role = found.size === 1 ? [...found.values()][0] : undefined;
    if (!role?.areaId) reasons.add('Categoría vacía, sin equivalencia o ambigua en el catálogo de cargos.');
    const coaching = row.coaching || normalize(row.nomina) === 'COACHING' || normalize(row.legajo) === 'COACHING';
    const freelance = /FREE ?LANCE/.test(normalize(row.nomina));
    const contract = normalize(row.nomina) === 'CONTRATO 450';
    if (!contract && normalize(row.legajo) === 'CONTRATO 450') issue('CONTRATO 450 corresponde a Modalidad, no al número de Legajo.', row.line);
    const legajo = contract && (!row.legajo.trim() || normalize(row.legajo) === 'CONTRATO 450')
      ? (normalize(member?.legajo ?? '') === 'CONTRATO 450' ? null : member?.legajo ?? null)
      : (normalize(row.legajo) === 'COACHING' ? '' : row.legajo.trim()) ||
      null;
    if (!legajo && !contract && !coaching && !freelance) reasons.add('Falta el número de legajo.');
    return [{ row, dni, member, key: member?.id ?? 'new:' + dni, role, legajo, coaching, freelance, reasons,
      parent: null as string | null, manager: null as string | null, manual: !!member?.manual,
      ownTeamSales: false, incomplete: null as string | null }];
  });
  const absent = members.filter(m => m.active && !present.has(identity(m.dni)) && normalize(m.nomina ?? '') !== 'CONVENCIONAL');
  const departures = absent.filter(m => !m.protected);
  const protectedMembers = absent.filter(m => m.protected);
  summary.protected = protectedMembers.length;
  summary.departures = departures.length;
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  const candidates: Candidate[] = entries.map(entry => ({
    key: entry.key, name: entry.row.name, dni: entry.dni, legajo: entry.legajo, role: entry.role,
  }));
  const existing = new Map(members.filter(m => m.active && !m.incomplete).map(m => [m.id, m]));
  // Explicit selectors are stable identifiers, never fuzzy name matches.
  function lookup(label: string): Candidate | undefined {
    if (label.startsWith('@')) {
      const id = label.slice(1);
      const member = existing.get(id);
      if (!member) return undefined;
      return candidates.find(c => c.key === id) ?? {
        key: id, name: member.name, dni: member.dni ?? '', legajo: member.legajo, role: roleById.get(member.role),
      };
    }
    if (label.startsWith('#')) return candidates.find((_, i) => String(entries[i].row.line) === label.slice(1));
    return label ? resolveReference(label, candidates) : undefined;
  }
  for (const {row} of entries) {
    if (row.manager && !lookup(row.manager)) unresolved.push({field:'manager',row});
    if (row.supervisor && !lookup(row.supervisor)) unresolved.push({field:'supervisor',row});
  }
  const references = referenceGroups(roster, members, roles, unresolved);
  // Keep a previously assigned UUID only if the same employee and manager are both
  // anchored by DNI. A new or changed assignment always requires a decision.
  for (const group of references) {
    group.lines = group.lines.filter(line => {
      const entry = entries.find(e=>e.row.line===line)!;
      const m = entry.member;
      const previous = group.field==='manager' ? m?.manager : m?.parent;
      if (!m?.active || m.manual || !previous || '@'+previous!==group.target ||
          preserveName(m.name,entry.row.name)!==m.name || !byKey.has(previous)) return true;
      entry.row[group.field]=group.target;
      return false;
    });
  }
  for (const entry of entries) {
    const { row, role, key, legajo, reasons } = entry;
    const number = legajoKey(row.nomina, legajo);
    if (number && (entries.some(other => other !== entry && legajoKey(other.row.nomina, other.legajo) === number) ||
      members.some(other => other.id !== key && legajoKey(other.nomina, other.legajo) === number))) {
      issue('Número de legajo asignado a otra identidad dentro de la misma empresa.', row.line);
    }
    const supervisor = lookup(row.supervisor);
    const manager = lookup(row.manager);
    if (manager?.key === key && !isManager(role)) reasons.add('La gerencia debe ser otra persona.');
    if (supervisor?.role?.seller) reasons.add('Un vendedor no puede ser responsable.');
    if (row.manager && !isManager(manager?.role)) reasons.add('GERENTE A CARGO «' + row.manager + '»: ' + (manager ? 'la persona encontrada figura como ' + (manager.role?.name ?? 'cargo sin configurar') + ', se requiere Gerencia o Dirección.' : 'el nombre y el código no identifican a una única persona en el archivo.'));
    entry.manager = isManager(manager?.role) && manager?.key !== key ? manager!.key : null;
    entry.ownTeamSales = role?.mapping === 'supervisor' && supervisor?.key === key;
    if (supervisor?.role?.seller && (supervisor.key !== key || role?.seller)) {
      byKey.get(supervisor.key)?.reasons.add(sellerWithReports);
    }
    if (role?.seller) {
      if (supervisor?.role?.mapping === 'supervisor' && supervisor.key !== key) entry.parent = supervisor.key;
      else reasons.add(row.supervisor ? 'SUPERVISOR - RESPONSABLE «' + row.supervisor + '»: ' + (supervisor ? 'la persona figura como ' + (supervisor.role?.name ?? 'cargo sin configurar') + ' y se requiere un supervisor distinto del vendedor.' : 'el nombre y el código no identifican a una única persona en el archivo.') : 'Falta el supervisor del vendedor.');
    } else if (supervisor && supervisor.key !== key && supervisor.role && !supervisor.role.seller &&
      (isManager(supervisor.role) || supervisor.role.mapping === 'supervisor' || supervisor.role.areaId === role?.areaId)) {
      entry.parent = supervisor.key;
    } else if (row.supervisor && supervisor?.key !== key) {
      reasons.add('SUPERVISOR - RESPONSABLE «' + row.supervisor + '»: ' + (supervisor ? 'el cargo ' + (supervisor.role?.name ?? 'sin configurar') + ' no corresponde a un responsable permitido para el sector.' : 'el nombre y el código no identifican a una única persona en el archivo.'));
    } else if (entry.manager) {
      entry.parent = entry.manager;
    }
  }
  for (const entry of entries) {
    const visited = new Set([entry.key]);
    let inherited: string | null = null;
    let current = entry.parent;
    while (current) {
      if (visited.has(current)) { entry.reasons.add('Ciclo en la jerarquía de responsables.'); break; }
      visited.add(current);
      const ancestor = byKey.get(current);
      const saved = existing.get(current);
      if (!ancestor && !saved) { entry.reasons.add('Responsable inactivo o incompleto.'); break; }
      if (saved?.manual) inherited ??= saved.manager;
      if (isManager(ancestor ? ancestor.role : roleById.get(saved!.role))) inherited ??= current;
      current = ancestor ? ancestor.parent : saved!.parent;
    }
    if (entry.manual) {
      inherited = entry.member!.manager;
      const saved = inherited && existing.get(inherited);
      if (!saved || !isManager(roleById.get(saved.role))) entry.reasons.add('Revisá la excepción manual de gerencia.');
    }
    if (entry.manager && entry.manager !== inherited && (!entry.role?.seller || entry.parent)) {
      entry.reasons.add('GERENTE A CARGO «' + entry.row.manager + '»: la gerencia declarada difiere de la que resulta del responsable en esta planilla.');
    }
    entry.manager = inherited;
    if ((entry.role?.seller || entry.role?.mapping === 'supervisor') && !entry.manager && (!entry.role?.seller || entry.parent)) {
      entry.reasons.add('Falta una Gerencia o Dirección válida para la asignación comercial.');
    }
  }
  // Dependants of an incomplete resource cannot enter the operational structure either.
  let changed: boolean;
  do {
    changed = false;
    for (const entry of entries) {
      if (entry.reasons.size) continue;
      if ([entry.parent, entry.manager].some(key => key && byKey.get(key)?.reasons.size)) {
        entry.reasons.add('El responsable o gerente está incompleto.');
        changed = true;
      }
    }
  } while (changed);
  const changes = entries.filter(entry => {
    const m = entry.member;
    if (entry.reasons.size) {
      if (m && entry.reasons.has(sellerWithReports)) entry.role = roleById.get(m.role) ?? entry.role;
      entry.incomplete = [...entry.reasons].join(' · ');
      summary.incomplete.push({ line: entry.row.line, message: entry.incomplete });
      entry.parent = null;
      if (!entry.manual) entry.manager = null;
    }
    if (!m) summary.hires++;
    else if (!m.active) summary.reactivations++;
    else if (m.name !== entry.row.name || m.legajo !== entry.legajo || m.nomina !== (entry.row.nomina || null) ||
      m.role !== (entry.role?.id ?? null) || m.area !== (entry.role?.areaId ?? null) || m.parent !== entry.parent ||
      m.manager !== entry.manager || m.manual !== entry.manual || m.coaching !== entry.coaching || m.freelance !== entry.freelance ||
      m.incomplete !== entry.incomplete || m.ownTeamSales !== entry.ownTeamSales) {
      summary.updates++;
    } else {
      summary.unchanged++;
      return false;
    }
    return true;
  });
  return { summary, changes, departures, entries,
    references: references.filter(group=>group.lines.length>0) };
}
