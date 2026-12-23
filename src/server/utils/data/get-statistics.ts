import {
  ApiStatisticsGet,
  ApiStatisticsGroup,
  ApiStatisticsPeriod,
  ApiStatisticsQuery,
  EntityTableName,
  Lang,
  OpportunityType,
  OptionTitle,
  ProfileVolunteeringType,
  STATISTICS_TOTAL_KEY,
  STATISTICS_UNKNOWN_KEY,
  StatisticsGranularity,
  StatisticsGroupBy,
  StatisticsMetric,
} from "need4deed-sdk";
import { BadRequestError, berlinTimeZone } from "../../../config";
import { dataSource } from "../../../data/data-source";
import {
  LEAD_FROM_METRIC,
  MATCH_METRIC,
} from "../../../data/entity/statistics-event.entity";
import { getTranslationFkColumn } from "../../../services/translation/registry";
import { resolveNeed4deedAgentId } from "./need4deed-agent";
import { MATCHED_VOLUNTEER_STATUSES } from "./no-match-found";
import { platformPoolSql } from "./platform-pool";
import {
  atBerlin,
  EMPTY_SNAPSHOT_MARKER_KEY,
  SNAPSHOT_KEY_SEPARATOR,
} from "./record-statistics-events";
import { legacyStatusTypeSql } from "./volunteer-types";

const MAX_PERIODS = 1000;

const STEP: Record<StatisticsGranularity, string> = {
  [StatisticsGranularity.MONTH]: "1 month",
  [StatisticsGranularity.QUARTER]: "3 months",
  [StatisticsGranularity.YEAR]: "1 year",
};

const PERIOD_FORMAT: Record<StatisticsGranularity, string> = {
  [StatisticsGranularity.MONTH]: "YYYY-MM",
  [StatisticsGranularity.QUARTER]: 'YYYY-"Q"Q',
  [StatisticsGranularity.YEAR]: "YYYY",
};

const TOTAL_TITLE: OptionTitle = { en: "Total", de: "Gesamt" };
const UNKNOWN_TITLE: OptionTitle = { en: "Unknown", de: "Unbekannt" };

const VOLUNTEERING_TYPE_TITLE: Record<ProfileVolunteeringType, OptionTitle> = {
  [ProfileVolunteeringType.ACCOMPANYING]: {
    en: "Accompanying",
    de: "Begleitend",
  },
  [ProfileVolunteeringType.REGULAR]: { en: "Regular", de: "Regelmäßig" },
  [ProfileVolunteeringType.EVENTS]: { en: "Events", de: "Veranstaltungen" },
  [ProfileVolunteeringType.REGULAR_ACCOMPANYING]: {
    en: "Regular + Accompanying",
    de: "Regelmäßig + Begleitend",
  },
};

interface MetricSource {
  from: string;
  counted?: string;
  at: string;
  filter?: string;
  exclude?: string;
  keys: Partial<Record<StatisticsGroupBy, { join?: string; key: string }>>;
}

const TOTAL_KEY_SQL = { key: `'${STATISTICS_TOTAL_KEY}'` };

const MATCHED_STATUSES_SQL = `(${MATCHED_VOLUNTEER_STATUSES.map(
  (status) => `'${status}'`,
).join(", ")})`;

const OPPORTUNITY_KEYS: MetricSource["keys"] = {
  [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
  [StatisticsGroupBy.OPPORTUNITY_TYPE]: { key: "r.type::text" },
  [StatisticsGroupBy.AGENT]: { key: "r.agent_id::text" },
  [StatisticsGroupBy.DISTRICT]: {
    join: `LEFT JOIN agent a ON a.id = r.agent_id
           LEFT JOIN district d ON d.id = COALESCE(
             r.district_id,
             CASE WHEN r.address_id IS NULL THEN a.district_id END
           )`,
    key: "d.id::text",
  },
};

const opportunityStatusEvents = (metric: StatisticsMetric): MetricSource => ({
  from: `(
    SELECT se.value_key AS id, se.occurred_at, se.district_id, se.opportunity_type
    FROM statistics_event se
    WHERE se.metric = '${metric}'
  ) r`,
  at: "r.occurred_at",
  keys: {
    [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
    [StatisticsGroupBy.OPPORTUNITY_TYPE]: { key: "r.opportunity_type" },
    [StatisticsGroupBy.DISTRICT]: { key: "r.district_id::text" },
  },
});

const volunteerSnapshots = (metric: StatisticsMetric): MetricSource => ({
  from: `(
    SELECT se.value_key AS id, se.occurred_at, se.district_id,
      NULLIF(split_part(se.value_key, '${SNAPSHOT_KEY_SEPARATOR}', 1), '') AS volunteer_type
    FROM statistics_event se
    WHERE se.metric = '${metric}' AND se.value_key <> '${EMPTY_SNAPSHOT_MARKER_KEY}'
  ) r`,
  at: "r.occurred_at",
  filter: `r.occurred_at = ${atBerlin(`LEAST(
    date_trunc($1, ${atBerlin("r.occurred_at")}) + $4::interval,
    date_trunc('month', ${atBerlin("now()")})
  )`)} - interval '1 millisecond'`,
  keys: {
    [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
    [StatisticsGroupBy.VOLUNTEER_TYPE]: { key: "r.volunteer_type" },
    [StatisticsGroupBy.DISTRICT]: { key: "r.district_id::text" },
  },
});

const REQUESTS_SOURCE: MetricSource = {
  from: "opportunity r",
  at: "r.created_at",
  keys: OPPORTUNITY_KEYS,
};

type MetricContext = { need4deedAgentId: number | null };

const ownedByAnotherNgo = (
  ownerColumn: string,
  { need4deedAgentId }: MetricContext,
) => `NOT ${platformPoolSql(ownerColumn, need4deedAgentId)}`;

const ownedVolunteers = (context: MetricContext): MetricSource => ({
  from: "volunteer r",
  at: "r.created_at",
  filter: ownedByAnotherNgo("r.owner_agent_id", context),
  keys: {
    [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
    [StatisticsGroupBy.AGENT]: { key: "r.owner_agent_id::text" },
    [StatisticsGroupBy.VOLUNTEER_TYPE]: {
      key: legacyStatusTypeSql("r.status_types"),
    },
  },
});

const ownedVolunteerMatches = (context: MetricContext): MetricSource => ({
  from: `(
    SELECT ov.volunteer_id AS id, ov.opportunity_id, ov.status, ov.created_at,
      v.owner_agent_id
    FROM opportunity_volunteer ov
    JOIN volunteer v ON v.id = ov.volunteer_id
  ) r`,
  at: "r.created_at",
  filter: `r.status IN ${MATCHED_STATUSES_SQL} AND ${ownedByAnotherNgo("r.owner_agent_id", context)}`,
  keys: {
    [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
    [StatisticsGroupBy.AGENT]: { key: "r.owner_agent_id::text" },
    [StatisticsGroupBy.OPPORTUNITY_TYPE]: {
      join: "JOIN opportunity o ON o.id = r.opportunity_id",
      key: "o.type::text",
    },
  },
});

const METRICS: Record<
  StatisticsMetric,
  MetricSource | ((context: MetricContext) => MetricSource)
> = {
  [StatisticsMetric.OWNED_VOLUNTEERS]: ownedVolunteers,
  [StatisticsMetric.OWNED_VOLUNTEER_MATCHES]: ownedVolunteerMatches,
  [StatisticsMetric.NEW_VOLUNTEERS]: {
    from: "volunteer r",
    counted: `(
      SELECT v.*, NULLIF(p.email, '') IS NOT NULL AND row_number() OVER (
        PARTITION BY lower(NULLIF(p.email, '')) ORDER BY v.created_at, v.id
      ) > 1 AS is_repeat
      FROM volunteer v JOIN person p ON p.id = v.person_id
    ) r`,
    at: "r.created_at",
    exclude: "r.is_repeat",
    keys: {
      [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
      [StatisticsGroupBy.VOLUNTEER_TYPE]: {
        key: legacyStatusTypeSql("r.status_types"),
      },
      [StatisticsGroupBy.DISTRICT]: {
        join: `LEFT JOIN deal_district dd ON dd.deal_id = r.deal_id
               LEFT JOIN district d ON d.id = dd.district_id`,
        key: "d.id::text",
      },
    },
  },
  [StatisticsMetric.REQUESTS]: REQUESTS_SOURCE,
  [StatisticsMetric.NEW_OPPORTUNITIES]: REQUESTS_SOURCE,
  [StatisticsMetric.PAST_OPPORTUNITIES]: opportunityStatusEvents(
    StatisticsMetric.PAST_OPPORTUNITIES,
  ),
  [StatisticsMetric.VALIDATED_OPPORTUNITIES]: opportunityStatusEvents(
    StatisticsMetric.VALIDATED_OPPORTUNITIES,
  ),
  [StatisticsMetric.ACTIVE_VOLUNTEERS]: volunteerSnapshots(
    StatisticsMetric.ACTIVE_VOLUNTEERS,
  ),
  [StatisticsMetric.AVAILABLE_VOLUNTEERS]: volunteerSnapshots(
    StatisticsMetric.AVAILABLE_VOLUNTEERS,
  ),
  [StatisticsMetric.LEAD_FROM]: {
    from: "statistics_event r",
    at: "r.occurred_at",
    filter: `r.metric = '${LEAD_FROM_METRIC}'`,
    keys: {
      [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
      [StatisticsGroupBy.LEAD_FROM]: {
        join: "LEFT JOIN lead_from lf ON lf.id::text = r.value_key",
        key: "lf.id::text",
      },
    },
  },
  [StatisticsMetric.MATCHED_VOLUNTEERS]: {
    from: `(
      SELECT split_part(se.value_key, '${SNAPSHOT_KEY_SEPARATOR}', 2) AS id,
        se.occurred_at, se.opportunity_type
      FROM statistics_event se
      WHERE se.metric = '${MATCH_METRIC}'
    ) r`,
    at: "r.occurred_at",
    keys: {
      [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
      [StatisticsGroupBy.OPPORTUNITY_TYPE]: { key: "r.opportunity_type" },
    },
  },
  [StatisticsMetric.MATCHED_OPPORTUNITIES]: {
    from: `(
      SELECT DISTINCT ON (opportunity_id) opportunity_id AS id, occurred_at,
        district_id, opportunity_type
      FROM (
        SELECT split_part(se.value_key, '${SNAPSHOT_KEY_SEPARATOR}', 1) AS opportunity_id,
          se.occurred_at, se.district_id, se.opportunity_type
        FROM statistics_event se
        WHERE se.metric = '${MATCH_METRIC}'
      ) m
      ORDER BY opportunity_id, occurred_at
    ) r`,
    at: "r.occurred_at",
    keys: {
      [StatisticsGroupBy.NONE]: TOTAL_KEY_SQL,
      [StatisticsGroupBy.OPPORTUNITY_TYPE]: { key: "r.opportunity_type" },
      [StatisticsGroupBy.AGENT]: {
        join: "LEFT JOIN opportunity o ON o.id::text = r.id",
        key: "o.agent_id::text",
      },
      [StatisticsGroupBy.DISTRICT]: { key: "r.district_id::text" },
    },
  },
  [StatisticsMetric.UNMATCHED_OPPORTUNITIES]: {
    from: "opportunity r",
    at: "r.created_at",
    filter: `NOT EXISTS (
      SELECT 1 FROM statistics_event se
      WHERE se.metric = '${MATCH_METRIC}'
        AND split_part(se.value_key, '${SNAPSHOT_KEY_SEPARATOR}', 1) = r.id::text
        AND se.occurred_at < ${atBerlin(`date_trunc($1, ${atBerlin("r.created_at")}) + $4::interval`)}
    )`,
    keys: OPPORTUNITY_KEYS,
  },
};

async function getLeadFromGroups(): Promise<ApiStatisticsGroup[]> {
  const fk = getTranslationFkColumn(EntityTableName.LEAD);
  const rows: { id: number; title: string; iso: string | null; t: string }[] =
    await dataSource.query(
      `SELECT lf.id, lf.title, l.iso_code AS iso, ft.translation AS t
       FROM lead_from lf
       LEFT JOIN field_translation ft ON ft.${fk} = lf.id AND ft.field_name = 'title'
       LEFT JOIN language l ON l.id = ft.language_id
       ORDER BY lf.id`,
    );
  const groups = new Map<number, ApiStatisticsGroup>();
  for (const row of rows) {
    const group = groups.get(row.id) ?? {
      key: String(row.id),
      title: { en: row.title, de: row.title },
    };
    if ((row.iso === Lang.EN || row.iso === Lang.DE) && row.t) {
      group.title[row.iso] = row.t;
    }
    groups.set(row.id, group);
  }
  return [...groups.values()];
}

async function getAgentGroups(keys: string[]): Promise<ApiStatisticsGroup[]> {
  const ids = [...new Set(keys)].map(Number).filter(Number.isInteger);
  if (ids.length === 0) {
    return [];
  }
  const agents: { id: number; title: string }[] = await dataSource.query(
    "SELECT id, title FROM agent WHERE id = ANY($1) ORDER BY title, id",
    [ids],
  );
  return agents.map(({ id, title }) => ({
    key: String(id),
    title: { en: title, de: title },
  }));
}

async function getGroups(
  groupBy: StatisticsGroupBy,
  keys: string[],
): Promise<ApiStatisticsGroup[]> {
  switch (groupBy) {
    case StatisticsGroupBy.AGENT:
      return getAgentGroups(keys);
    case StatisticsGroupBy.NONE:
      return [{ key: STATISTICS_TOTAL_KEY, title: TOTAL_TITLE }];
    case StatisticsGroupBy.VOLUNTEER_TYPE:
      return Object.values(ProfileVolunteeringType).map((key) => ({
        key,
        title: VOLUNTEERING_TYPE_TITLE[key],
      }));
    case StatisticsGroupBy.OPPORTUNITY_TYPE:
      return Object.values(OpportunityType).map((key) => ({
        key,
        title: VOLUNTEERING_TYPE_TITLE[key],
      }));
    case StatisticsGroupBy.DISTRICT: {
      const districts: { id: number; title: string }[] = await dataSource.query(
        "SELECT id, title FROM district ORDER BY id",
      );
      return districts.map(({ id, title }) => ({
        key: String(id),
        title: { en: title, de: title },
      }));
    }
    case StatisticsGroupBy.LEAD_FROM:
      return getLeadFromGroups();
  }
}

async function getTotalsBeforeTracking(): Promise<Record<string, number>> {
  const rows: { key: string; count: number }[] = await dataSource.query(
    `SELECT lf.id::text AS key, GREATEST(lf.count - COUNT(se.id), 0)::int AS count
     FROM lead_from lf
     LEFT JOIN statistics_event se ON se.metric = $1 AND se.value_key = lf.id::text
     GROUP BY lf.id ORDER BY lf.id`,
    [LEAD_FROM_METRIC],
  );
  return Object.fromEntries(rows.map(({ key, count }) => [key, count]));
}

export async function getStatistics(
  metric: StatisticsMetric,
  {
    granularity,
    from,
    to,
    groupBy = StatisticsGroupBy.NONE,
  }: ApiStatisticsQuery,
): Promise<ApiStatisticsGet> {
  const entry = METRICS[metric];
  const source =
    typeof entry === "function"
      ? entry({
          need4deedAgentId: await resolveNeed4deedAgentId(dataSource.manager),
        })
      : entry;
  const allowedGroupBy = Object.keys(source.keys) as StatisticsGroupBy[];
  const groupKey = source.keys[groupBy];
  if (!groupKey) {
    throw new BadRequestError(
      `Metric "${metric}" cannot be grouped by "${groupBy}".`,
    );
  }

  if (from && to && from >= to) {
    throw new BadRequestError(`"from" must be before "to".`);
  }

  const filter = source.filter ? `AND ${source.filter}` : "";
  const exclude = source.exclude ? `AND NOT ${source.exclude}` : "";
  const nowLocal = `(now() AT TIME ZONE '${berlinTimeZone}')`;
  const [range]: { fromLocal: string; toLocal: string; periodCount: number }[] =
    await dataSource.query(
      `WITH bounds AS (
         SELECT
           date_trunc($1, COALESCE(
             $2::timestamp,
             LEAST(
               (SELECT ${atBerlin(`min(${source.at})`)} FROM ${source.from} WHERE TRUE ${filter}),
               $3::timestamp - interval '1 microsecond'
             ),
             ${nowLocal}
           )) AS from_local,
           date_trunc($1, COALESCE($3::timestamp - interval '1 microsecond', ${nowLocal})) + $4::interval AS to_local
       )
       SELECT from_local::text AS "fromLocal", to_local::text AS "toLocal",
         (SELECT count(*)::int FROM (
           SELECT 1 FROM generate_series(from_local, to_local - interval '1 microsecond', $4::interval)
           LIMIT ${MAX_PERIODS + 1}
         ) s) AS "periodCount"
       FROM bounds`,
      [granularity, from ?? null, to ?? null, STEP[granularity]],
    );
  if (!range.periodCount) {
    throw new BadRequestError(`The range from "from" to "to" is empty.`);
  }
  if (range.periodCount > MAX_PERIODS) {
    throw new BadRequestError(
      `Range spans more than ${MAX_PERIODS} periods; narrow it or use a coarser granularity.`,
    );
  }

  const rowsQuery: Promise<
    {
      period: string;
      start: Date;
      key: string | null;
      isTotal: boolean | null;
      count: number | null;
    }[]
  > = dataSource.query(
    `WITH src AS (
       SELECT r.id AS record_id, ${atBerlin(source.at)} AS local_at, ${groupKey.key} AS key
       FROM ${source.counted ?? source.from} ${groupKey.join ?? ""}
       WHERE ${source.at} >= ${atBerlin("$2::timestamp")}
         AND ${source.at} < ${atBerlin("$3::timestamp")} ${filter} ${exclude}
     ),
     counts AS (
       SELECT date_trunc($1, local_at) AS bucket,
         COALESCE(key, '${STATISTICS_UNKNOWN_KEY}') AS key,
         GROUPING(key) = 1 AS is_total,
         COUNT(DISTINCT record_id)::int AS count
       FROM src
       GROUP BY GROUPING SETS ((1, key), (1))
     )
     SELECT to_char(s, $5) AS period, s AT TIME ZONE '${berlinTimeZone}' AS start,
       c.key, c.is_total AS "isTotal", c.count
     FROM generate_series($2::timestamp, $3::timestamp - interval '1 microsecond', $4::interval) s
     LEFT JOIN counts c ON c.bucket = s
     ORDER BY s`,
    [
      granularity,
      range.fromLocal,
      range.toLocal,
      STEP[granularity],
      PERIOD_FORMAT[granularity],
    ],
  );
  const groupsQuery =
    groupBy === StatisticsGroupBy.AGENT
      ? rowsQuery.then((rows) =>
          getGroups(
            groupBy,
            rows.flatMap(({ key, isTotal }) => (key && !isTotal ? [key] : [])),
          ),
        )
      : getGroups(groupBy, []);
  const [rows, groups, totalsBeforeTracking] = await Promise.all([
    rowsQuery,
    groupsQuery,
    groupBy === StatisticsGroupBy.LEAD_FROM
      ? getTotalsBeforeTracking()
      : undefined,
  ]);

  const periods = new Map<string, ApiStatisticsPeriod>();
  for (const { period, start, key, isTotal, count } of rows) {
    const entry = periods.get(period) ?? {
      period,
      start,
      counts: {},
      total: 0,
    };
    periods.set(period, entry);
    if (count === null) {
      continue;
    }
    if (isTotal) {
      entry.total = count;
      continue;
    }
    entry.counts[key ?? STATISTICS_UNKNOWN_KEY] = count;
  }

  const hasUnknown = [...periods.values()].some(
    ({ counts }) => STATISTICS_UNKNOWN_KEY in counts,
  );

  return {
    metric,
    granularity,
    groupBy,
    allowedGroupBy,
    groups: hasUnknown
      ? [...groups, { key: STATISTICS_UNKNOWN_KEY, title: UNKNOWN_TITLE }]
      : groups,
    periods: [...periods.values()],
    ...(totalsBeforeTracking ? { totalsBeforeTracking } : {}),
  };
}
