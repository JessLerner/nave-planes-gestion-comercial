import type { Role, SheetRow } from './roster-preview';

export type BatchRow = SheetRow & { status: string; coaching: boolean };
export type BatchMember = {
  id: string; name: string; dni: string | null; legajo: string | null; nomina: string | null;
  active: boolean; role: string; area: string; parent: string | null; manager: string | null;
  manual: boolean; coaching: boolean; freelance: boolean; linked: boolean; protected: boolean; team: string | null;
  incomplete: string | null; ownTeamSales: boolean; revision: string;
};
type Finding = { line?: number; message: string };
export type BatchSummary = {
  hires: number; updates: number; reactivations: number; departures: number;
  unchanged: number; protected: number; excluded: number; errors: Finding[]; incomplete: Finding[];
};
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ').trim();
const identity = (value?: string | null) => (value ?? '').replace(/[.\s]/g, '');
const legajoKey = (company?: string | null, legajo?: string | null) =>
  legajo && normalize(legajo) !== 'COACHING' ? normalize(company ?? '') + ':' + legajo.trim().toUpperCase() : '';
const sellerWithReports = 'Figura como responsable en el archivo, pero su cargo es Vendedor.';
const isManager = (role?: Role) => ['gerente', 'admin', 'direccion'].includes(role?.mapping ?? '');

function closeToken(a: string, b: string) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  const i = [...a].findIndex((letter, index) => letter !== b[index]);
  if (i < 0) return true;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

type Candidate = { key: string; name: string; dni: string; legajo: string | null; role?: Role };
function resolveReference(label: string, candidates: Candidate[]) {
  const normalized = normalize(label);
  const suffix = normalized.match(/(?: (?:NP )?(LEG(?:AJO)?|COA(?:CHING)?)|) (\d+)$/);
  const name = suffix ? normalized.slice(0, suffix.index).trim() : normalized;
  const tokens = name.split(' ').filter(Boolean);
  if (tokens.length < 2) return undefined;
  const eligible = candidates.filter(person => !suffix || (suffix[1]?.startsWith('LEG')
    ? String(person.legajo) === suffix[2] : person.dni === suffix[2] || (!suffix[1] && String(person.legajo) === suffix[2])));
  // A mistyped auxiliary code may be ignored only if it identifies nobody
  // and the full normalized name uniquely identifies a candidate.
  if (suffix && !eligible.length) {
    const fullName = candidates.filter(person => normalize(person.name) === name);
    const match = fullName[0];
    const code = suffix[1]?.startsWith('LEG') ? match?.legajo : match?.dni;
    if (fullName.length === 1 && code && code.length === suffix[2].length && closeToken(code, suffix[2])) return match;
  }
  const exact = eligible.filter(person => normalize(person.name) === name);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const sorted = (values: string[]) => [...values].sort().join(' ');
  const reordered = eligible.filter(person => sorted(normalize(person.name).split(' ')) === sorted(tokens));
  if (reordered.length) return reordered.length === 1 ? reordered[0] : undefined;
  const partial = eligible.filter(person => {
    const full = normalize(person.name).split(' ');
    return full.length >= 2 && (tokens.every(part => full.includes(part)) || full.every(part => tokens.includes(part)));
  });
  if (partial.length) return partial.length === 1 ? partial[0] : undefined;
  const close = eligible.filter(person => {
    const full = normalize(person.name).split(' ');
    if (full.length !== tokens.length) return false;
    const differences = full.filter((part, index) => part !== tokens[index]);
    return differences.length === 1 && full.every((part, index) => closeToken(part, tokens[index]));
  });
  return close.length === 1 ? close[0] : undefined;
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
  const entries = roster.flatMap(row => {
    const dni = identity(row.dni);
    const matches = members.filter(member => identity(member.dni) === dni);
    const member = matches[0];
    if (!/^\d{7,8}$/.test(dni)) issue('DNI inválido.', row.line);
    else if (rows.filter(other => identity(other.dni) === dni).length > 1) issue('DNI duplicado en el archivo.', row.line);
    else if (matches.length > 1) issue('DNI ambiguo en Legajos.', row.line);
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
    let role = found.size === 1 ? [...found.values()][0] : undefined;
    if (!role?.areaId) {
      reasons.add('Categoría vacía, sin equivalencia o ambigua en el catálogo de cargos.');
      role = member ? roleById.get(member.role) : undefined;
    }
    if (member?.linked && role && member.role !== role.id && roleById.get(member.role)?.mapping !== role.mapping) {
      reasons.add('El cambio de cargo afecta una cuenta vinculada. Revisá el cargo y el acceso de esa cuenta.');
      role = roleById.get(member.role);
    }
    const coaching = row.coaching || normalize(row.nomina) === 'COACHING' || normalize(row.legajo) === 'COACHING';
    const freelance = /FREE ?LANCE/.test(normalize(row.nomina));
    const legajo = (normalize(row.legajo) === 'COACHING' ? '' : row.legajo.trim()) ||
      (coaching || freelance ? null : member?.legajo ?? null);
    if (!legajo && !coaching && !freelance) reasons.add('Falta el número de legajo.');
    return [{ row, dni, member, key: member?.id ?? 'new:' + dni, role, legajo, coaching, freelance, reasons,
      parent: null as string | null, manager: null as string | null, manual: Boolean(member?.manual),
      ownTeamSales: false, incomplete: null as string | null }];
  });
  const absent = members.filter(m => m.active && !present.has(identity(m.dni)) && normalize(m.nomina ?? '') !== 'CONVENCIONAL');
  const departures = absent.filter(m => !m.protected);
  const protectedMembers = absent.filter(m => m.protected);
  summary.protected = protectedMembers.length;
  summary.departures = departures.length;
  if (departures.some(m => !/^\d{7,8}$/.test(identity(m.dni)))) {
    issue('Hay Legajos activos sin DNI válido. Corregí sus identidades antes de evaluar ausencias.');
  }
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  const protectedById = new Map(protectedMembers.map(m => [m.id, m]));
  const candidates: Candidate[] = [
    ...entries.map(entry => ({ key: entry.key, name: entry.row.name, dni: entry.dni, legajo: entry.legajo, role: entry.role })),
    ...protectedMembers.filter(m => !m.incomplete).map(m => ({
      key: m.id, name: m.name, dni: identity(m.dni), legajo: m.legajo, role: roleById.get(m.role),
    })),
  ];
  for (const entry of entries) {
    const { row, role, key, legajo, member, reasons } = entry;
    const number = legajoKey(row.nomina, legajo);
    if (number && (entries.some(other => other !== entry && legajoKey(other.row.nomina, other.legajo) === number) ||
      members.some(other => other.id !== key && legajoKey(other.nomina, other.legajo) === number))) {
      issue('Número de legajo asignado a otra identidad dentro de la misma empresa.', row.line);
    }
    const supervisor = row.supervisor ? resolveReference(row.supervisor, candidates) : undefined;
    const manager = row.manager ? resolveReference(row.manager, candidates) : undefined;
    if (row.manager && !isManager(manager?.role)) reasons.add('GERENTE A CARGO «' + row.manager + '»: ' + (manager ? 'la persona encontrada figura como ' + (manager.role?.name ?? 'cargo sin configurar') + ', se requiere Gerencia o Dirección.' : 'el nombre y el código no identifican a una única persona en el archivo.'));
    if (member?.manual && member.manager !== manager?.key && isManager(manager?.role) && manager?.key !== key) {
      reasons.add('La gerencia informada contradice una asignación manual vigente.');
    }
    if (member?.manual && member.manager && !candidates.some(p => p.key === member.manager && isManager(p.role))) {
      reasons.add('La asignación manual apunta a un gerente fuera de la estructura activa.');
    }
    entry.manager = entry.manual ? member?.manager ?? null : isManager(manager?.role) && manager?.key !== key ? manager!.key : null;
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
  const departing = new Set(departures.map(member => member.id));
  for (const member of protectedMembers) {
    if ((member.parent && departing.has(member.parent)) || (member.manager && departing.has(member.manager))) {
      issue('Una cuenta protegida ausente depende de un responsable que quedaría inactivo. Incluí su asignación vigente.');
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
      const protectedAncestor = protectedById.get(current);
      const role = ancestor?.role ?? roleById.get(protectedAncestor?.role ?? '');
      const manual = ancestor?.manual ? ancestor.manager : protectedAncestor?.manual ? protectedAncestor.manager : null;
      inherited ??= manual ?? (isManager(role) ? current : null);
      current = ancestor ? ancestor.parent : protectedAncestor?.parent ?? null;
    }
    if (!entry.manual) {
      if (entry.manager && entry.manager !== inherited && (!entry.role?.seller || entry.parent)) entry.reasons.add('La gerencia informada no coincide con la jerarquía del responsable.');
      entry.manager = inherited;
    }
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
  return { summary, changes, departures };
}
