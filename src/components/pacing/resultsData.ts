import type { Report } from './PacingDashboard';
import { goalConfiguration, goalDifference, sumGoals, type GoalConfiguration } from './goalConfiguration';
import { COMMERCIAL_GOAL_BRANDS } from '../../utils/commercialGoals';
import { calculateTeamTarget, calculateWorkingDays } from '../../utils/businessLogic';
import { commercialIndicators, salesTeamTarget } from '../../utils/commercialIndicators';

export type ActivityRow = { day: string; brand: string; team_id?: string; units: number; priced: number; collected: number | null };
export const countOperations = (rows: readonly { count: number }[]) => rows.reduce((total, row) => total + row.count, 0);
const brandKey = (brand: string) => brand.normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').toLowerCase();
export const sameBrand = (a: string, b: string) => brandKey(a) === brandKey(b);

export const achievement = (count: number | null, goal: number | null) =>
  count !== null && goal !== null && goal > 0 ? 100 * count / goal : null;

export function activityTicket(rows: readonly ActivityRow[]) {
  const priced = rows.reduce((sum, row) => sum + row.priced, 0);
  return priced > 0 ? rows.reduce((sum, row) => sum + (row.collected ?? 0), 0) / priced : null;
}

export function commercialResults(report: Report, goals: GoalConfiguration | undefined, role: string) {
  const { period, today } = report;
  const global = role === 'admin' || role === 'direccion';
  const future = today < period.start;
  const coverage = report.sales_coverage_certified === true;
  const source = report.cantadas;
  const days = calculateWorkingDays(period.start, period.end, today, period.exclusions);
  const measured = (count: number) => count > 0 || (!future && (coverage || period.open)) ? count : null;
  const pace = (count: number | null, target: number | null) => count === null
    ? null : commercialIndicators(count, target, days.elapsedWorkingDays, days.totalWorkingDays);
  const projection = (count: number | null) => period.open ? pace(count, null)?.projectedSales ?? null : null;
  const configured = goals ? goalConfiguration(goals, period.open, role, report) : undefined;
  const recordedTeams = new Map(configured?.teams.filter(t => t.id).map(team => [team.id, team]));
  const companyGoal = configured?.company.saved?.value ?? report.totalGoals?.find(row => row.team_id === null && row.kind === 'direction')?.value ?? null;
  const teamRoster = new Map(report.teams.map(team => [team.id, team]));
  for (const team of recordedTeams.values()) {
    if (!teamRoster.has(team.id)) teamRoster.set(team.id, { id: team.id, name: team.name, supervisor: team.supervisor,
      manager: null, manager_id: null, target_override: null });
  }
  const teams = [...teamRoster.values()].map(team => {
    const settings = recordedTeams.get(team.id);
    const people = new Map(report.sellers.filter(s => s.team_id === team.id).map(s => [s.id, s.name]));
    const sellerGoals = new Map<string, number | null>();
    for (const field of settings?.sellers ?? []) {
      const id = field.key.slice('seller:'.length);
      people.set(id, field.label);
      sellerGoals.set(id, field.saved?.value ?? null);
    }
    const proposed = settings?.proposed.saved?.value ?? report.totalGoals?.find(row => row.team_id === team.id && row.kind === 'direction')?.value ?? null;
    const assigned = sumGoals([...sellerGoals.values()]);
    const teamSales = source?.filter(row => row.team_id === team.id);
    const sales = teamSales ? measured(countOperations(teamSales)) : null;
    const teamPresentations = report.confirmations?.filter(row => row.team_id === team.id);
    const sellers = [...people].sort(([, a], [, b]) => a.localeCompare(b, 'es-AR')).map(([id, name]) => {
      const sales = teamSales ? measured(countOperations(teamSales.filter(row => row.seller_id === id))) : null;
      const target = sellerGoals.get(id) ?? null;
      return { id, name, sales, target, projection: projection(sales), achievement: achievement(sales, target),
        presented: !future && teamPresentations && !teamPresentations.some(row => row.seller_id === null)
          ? countOperations(teamPresentations.filter(row => row.seller_id === id)) : null };
    });
    const declared = team.target_override;
    const operational = declared ?? (period.open && !global && assigned.amount !== null && team.id !== 'exception'
      ? salesTeamTarget([...sellerGoals.values()]) : null);
    const suggested = period.open && operational === null && period.target !== null && team.id !== 'exception' && sellers.length
      ? calculateTeamTarget(period.target, sellers.length) : null;
    const target = assigned.complete ? assigned.amount : null;
    return { ...team, supervisor: settings?.supervisor ?? team.supervisor, sellers, proposed, assigned, sales,
      presented: !future && teamPresentations ? countOperations(teamPresentations) : null, declared, operational, suggested,
      unassigned: countOperations(teamSales?.filter(row => row.seller_id === null) ?? []),
      projection: projection(sales), proposedAchievement: achievement(sales, proposed),
      assignedAchievement: achievement(sales, target), difference: goalDifference(target, proposed) };
  });
  const namedTeams = teams.filter(team => team.id !== 'exception');
  const totalAssigned = sumGoals(namedTeams.map(t => t.assigned));
  const totalProposed = sumGoals(namedTeams.map(t => t.proposed));
  const teamSalesTotal = sumGoals(teams.map(t => t.sales));
  const globalCut = global ? report.globalCantadas : undefined;
  const sales = globalCut ? (future ? null : globalCut.total) : source ? measured(countOperations(source)) : null;
  const presented = report.confirmations && !future ? countOperations(report.confirmations) : null;
  const activity = globalCut ? globalCut.breakdown : report.cantadasBreakdown;
  const byBrand = COMMERCIAL_GOAL_BRANDS.map(brand => {
    const target = configured?.brands.find(goal => goal.label === brand)?.saved?.value ?? null;
    const records = activity?.filter(row => sameBrand(row.brand, brand));
    const amount = globalCut ? records?.reduce((n, row) => n + row.units, 0)
      : source ? countOperations(source.filter(row => sameBrand(row.brand, brand))) : undefined;
    const sales = amount === undefined || future ? null : globalCut ? amount : measured(amount);
    const rhythm = pace(sales, target);
    return { brand, target, sales, achievement: achievement(sales, target), projection: projection(sales),
      average: rhythm?.dailyPace ?? null, required: period.open ? rhythm?.requiredDailyPace ?? null : null,
      presented: report.confirmations && !future ? countOperations(report.confirmations.filter(row => sameBrand(row.brand, brand))) : null,
      ticket: records ? activityTicket(records) : null };
  });
  const daily = globalCut?.daily ?? activity;
  const presentedUndated = report.externalPresentations ? countOperations(report.externalPresentations.externalUndated) : null;
  return { teams, namedTeams, companyGoal, totalAssigned, totalProposed, teamSalesTotal, sales, presented, byBrand, daily,
    days, future, coverage, global, pace, projection, presentedUndated,
    ticket: globalCut?.ticket ?? (activity ? activityTicket(activity) : null),
    priced: globalCut?.priced ?? activity?.reduce((n, row) => n + row.priced, 0) ?? null };
}

export function cumulativeSales(
  period: Report['period'], today: string, daily: readonly { day: string; units: number }[] | undefined,
  proposed: number | null, assigned: number | null, coverage: boolean,
) {
  const observations = new Map<string, number>();
  for (const row of daily ?? []) observations.set(row.day, (observations.get(row.day) ?? 0) + row.units);
  const totalDays = calculateWorkingDays(period.start, period.end, today, period.exclusions).totalWorkingDays;
  const points = [];
  let elapsed = 0;
  let cumulative = 0;
  const end = Date.parse(period.end);
  for (let time = Date.parse(period.start); time <= end; time += 86400000) {
    const day = new Date(time).toISOString().slice(0, 10);
    const working = calculateWorkingDays(day, day, day, period.exclusions).totalWorkingDays > 0;
    if (working) elapsed++;
    const observed = observations.get(day);
    cumulative += observed ?? 0;
    if (!working && observed === undefined) continue;
    points.push({ day,
      actual: day <= today && daily && (observed !== undefined || coverage) ? cumulative : null,
      proposed: proposed !== null && totalDays > 0 ? proposed * elapsed / totalDays : null,
      assigned: assigned !== null && totalDays > 0 ? assigned * elapsed / totalDays : null });
  }
  return points;
}
