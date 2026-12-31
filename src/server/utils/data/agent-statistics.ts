import {
  ApiAgentStatisticsCounts,
  ApiAgentStatisticsCurrent,
  ApiAgentStatisticsGet,
  ApiAgentStatisticsMonth,
  OpportunityStatusType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { BadRequestError, berlinTimeZone } from "../../../config";
import { dataSource } from "../../../data/data-source";
import { MATCHED_VOLUNTEER_STATUSES } from "./no-match-found";

export const AGENT_STATISTICS_DEFAULT_MONTHS = 12;
export const AGENT_STATISTICS_MAX_MONTHS = 120;

const inRange = (column: string) =>
  `${column} >= ($2::timestamp AT TIME ZONE $1) AND ${column} < ($3::timestamp AT TIME ZONE $1)`;
const monthOf = (column: string) =>
  `to_char(${column} AT TIME ZONE $1, 'YYYY-MM')`;

type Range = { from: string; to: string; months: string[] };

const roundHours = (hours: number) => Math.round(hours * 100) / 100;

async function resolveRange(from?: string, to?: string): Promise<Range> {
  const [bounds]: { from: string; to: string }[] = await dataSource.query(
    `WITH current_month AS (
       SELECT date_trunc('month', now() AT TIME ZONE $1)::date AS start
     ), upper_bound AS (
       SELECT COALESCE(
         $3::date,
         GREATEST(
           start + interval '1 month',
           date_trunc('month', $2::date) + interval '1 month'
         )::date
       ) AS "to"
       FROM current_month
     )
     SELECT
       to_char(COALESCE(
         $2::date,
         (date_trunc('month', "to" - 1) - $4::int * interval '1 month')::date
       ), 'YYYY-MM-DD') AS "from",
       to_char("to", 'YYYY-MM-DD') AS "to"
     FROM upper_bound`,
    [
      berlinTimeZone,
      from ?? null,
      to ?? null,
      AGENT_STATISTICS_DEFAULT_MONTHS - 1,
    ],
  );
  if (bounds.from >= bounds.to) {
    throw new BadRequestError(`"from" must be before "to".`);
  }
  const months: { month: string }[] = await dataSource.query(
    `SELECT to_char(m, 'YYYY-MM') AS month
     FROM generate_series(
       date_trunc('month', $1::timestamp),
       $2::timestamp - interval '1 microsecond',
       interval '1 month'
     ) m
     LIMIT ${AGENT_STATISTICS_MAX_MONTHS + 1}`,
    [bounds.from, bounds.to],
  );
  if (months.length > AGENT_STATISTICS_MAX_MONTHS) {
    throw new BadRequestError(
      `The range spans more than ${AGENT_STATISTICS_MAX_MONTHS} months.`,
    );
  }
  return { ...bounds, months: months.map(({ month }) => month) };
}

type MonthRow = {
  month: string;
  newOpportunities: number;
  newMatches: number;
  hoursLogged: string | null;
  volunteersWithHours: number;
  newOwnVolunteers: number;
};

async function countMonths(
  agentIds: number[],
  { from, to }: Range,
): Promise<Map<string, MonthRow>> {
  const rows: MonthRow[] = await dataSource.query(
    `WITH opportunities AS (
       SELECT ${monthOf("o.created_at")} AS month, count(*)::int AS n
       FROM opportunity o
       WHERE o.agent_id = ANY($4) AND ${inRange("o.created_at")}
       GROUP BY 1
     ), matches AS (
       SELECT ${monthOf("ov.created_at")} AS month, count(*)::int AS n
       FROM opportunity_volunteer ov
       JOIN opportunity o ON o.id = ov.opportunity_id
       WHERE o.agent_id = ANY($4) AND ov.status = ANY($5)
         AND ${inRange("ov.created_at")}
       GROUP BY 1
     ), hours AS (
       SELECT to_char(al.date, 'YYYY-MM') AS month,
         sum(al.hours) AS hours,
         count(DISTINCT ov.volunteer_id)::int AS volunteers
       FROM activity_log al
       JOIN opportunity_volunteer ov ON ov.id = al.opportunity_volunteer_id
       JOIN opportunity o ON o.id = ov.opportunity_id
       WHERE o.agent_id = ANY($4)
         AND al.skipped_at IS NULL
         AND al.date >= $2::date AND al.date < $3::date
       GROUP BY 1
     ), own AS (
       SELECT ${monthOf("v.created_at")} AS month, count(*)::int AS n
       FROM volunteer v
       WHERE v.owner_agent_id = ANY($4) AND ${inRange("v.created_at")}
       GROUP BY 1
     ), months AS (
       SELECT month FROM opportunities
       UNION SELECT month FROM matches
       UNION SELECT month FROM hours
       UNION SELECT month FROM own
     )
     SELECT m.month,
       COALESCE(opportunities.n, 0) AS "newOpportunities",
       COALESCE(matches.n, 0) AS "newMatches",
       hours.hours AS "hoursLogged",
       COALESCE(hours.volunteers, 0) AS "volunteersWithHours",
       COALESCE(own.n, 0) AS "newOwnVolunteers"
     FROM months m
     LEFT JOIN opportunities USING (month)
     LEFT JOIN matches USING (month)
     LEFT JOIN hours USING (month)
     LEFT JOIN own USING (month)`,
    [berlinTimeZone, from, to, agentIds, MATCHED_VOLUNTEER_STATUSES],
  );
  return new Map(rows.map((row) => [row.month, row]));
}

async function countVolunteersWithHours(
  agentIds: number[],
  { from, to }: Range,
): Promise<number> {
  const [{ n }]: { n: number }[] = await dataSource.query(
    `SELECT count(DISTINCT ov.volunteer_id)::int AS n
     FROM activity_log al
     JOIN opportunity_volunteer ov ON ov.id = al.opportunity_volunteer_id
     JOIN opportunity o ON o.id = ov.opportunity_id
     WHERE o.agent_id = ANY($1) AND al.skipped_at IS NULL
       AND al.date >= $2::date AND al.date < $3::date`,
    [agentIds, from, to],
  );
  return n;
}

async function countCurrent(
  agentIds: number[],
): Promise<ApiAgentStatisticsCurrent> {
  const byStatus: { status: OpportunityStatusType; n: number }[] =
    await dataSource.query(
      `SELECT o.status, count(*)::int AS n
       FROM opportunity o
       WHERE o.agent_id = ANY($1)
       GROUP BY o.status`,
      [agentIds],
    );
  const [counts]: { activeVolunteers: number; ownVolunteers: number }[] =
    await dataSource.query(
      `SELECT
         (SELECT count(DISTINCT ov.volunteer_id)::int
          FROM opportunity_volunteer ov
          JOIN opportunity o ON o.id = ov.opportunity_id
          WHERE o.agent_id = ANY($1) AND ov.status = $2) AS "activeVolunteers",
         (SELECT count(*)::int FROM volunteer v
          WHERE v.owner_agent_id = ANY($1)) AS "ownVolunteers"`,
      [agentIds, OpportunityVolunteerStatusType.ACTIVE],
    );
  const opportunitiesByStatus = Object.fromEntries(
    Object.values(OpportunityStatusType).map((status) => [status, 0]),
  ) as Record<OpportunityStatusType, number>;
  for (const { status, n } of byStatus) {
    if (status in opportunitiesByStatus) {
      opportunitiesByStatus[status] = n;
    }
  }
  return { opportunitiesByStatus, ...counts };
}

export async function getAgentStatistics(
  agentIds: number[],
  query: { from?: string; to?: string },
): Promise<ApiAgentStatisticsGet> {
  const range = await resolveRange(query.from, query.to);
  const counted = await countMonths(agentIds, range);
  const volunteersWithHours = await countVolunteersWithHours(agentIds, range);
  const current = await countCurrent(agentIds);

  const months: ApiAgentStatisticsMonth[] = range.months.map((month) => {
    const row = counted.get(month);
    return {
      month,
      newOpportunities: row?.newOpportunities ?? 0,
      newMatches: row?.newMatches ?? 0,
      hoursLogged: roundHours(Number(row?.hoursLogged ?? 0)),
      volunteersWithHours: row?.volunteersWithHours ?? 0,
      newOwnVolunteers: row?.newOwnVolunteers ?? 0,
    };
  });
  const sum = (key: keyof ApiAgentStatisticsCounts) =>
    months.reduce((total, month) => total + month[key], 0);
  const totals: ApiAgentStatisticsCounts = {
    newOpportunities: sum("newOpportunities"),
    newMatches: sum("newMatches"),
    hoursLogged: roundHours(
      [...counted.values()].reduce(
        (total, { hoursLogged }) => total + Number(hoursLogged ?? 0),
        0,
      ),
    ),
    volunteersWithHours,
    newOwnVolunteers: sum("newOwnVolunteers"),
  };

  return {
    agentIds,
    from: range.from,
    to: range.to,
    months,
    totals,
    current,
  };
}
