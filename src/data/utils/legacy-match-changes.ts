import {
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { QueryRunner } from "typeorm";
import { isVolunteerDeactivated } from "../../server/utils/data/is-volunteer-deactivated";
import { hasRecentOnetimerMatch } from "../../server/utils/data/onetimer-active-period";

export type LegacyMatchChange = [
  volunteerId: number,
  opportunityId: number,
  from: string,
  to: string,
  matchedOn?: string,
];

const recomputeStatusMatch = (
  table: "volunteer" | "opportunity",
  prefix: "vol" | "opp-vol",
  enumType: string,
  skip: string[],
) => `
WITH computed AS (
  SELECT
    t.id,
    CASE
      WHEN bool_or(ov.status IN ('opp-matched', 'opp-active'))
        THEN '${prefix}-matched'
      WHEN bool_or(ov.status = 'opp-pending')
        THEN '${prefix}-pending-match'
      WHEN t.status_match::text <> '${prefix}-no-matches'
        THEN '${prefix}-needs-rematch'
      ELSE '${prefix}-no-matches'
    END AS new_status
  FROM ${table} t
  LEFT JOIN opportunity_volunteer ov ON ov.${table}_id = t.id
  WHERE t.id = ANY($1)
    AND t.status_match::text NOT IN (${skip.map((s) => `'${s}'`).join(", ")})
  GROUP BY t.id
)
UPDATE ${table}
SET status_match = computed.new_status::"${enumType}"
FROM computed
WHERE ${table}.id = computed.id
  AND ${table}.status_match::text <> computed.new_status;
`;

async function recomputeMatchStatuses(
  queryRunner: QueryRunner,
  volunteerIds: number[],
  opportunityIds: number[],
): Promise<void> {
  await queryRunner.query(
    recomputeStatusMatch("volunteer", "vol", "volunteer_status_match_enum", [
      "vol-past",
    ]),
    [volunteerIds],
  );
  await queryRunner.query(
    recomputeStatusMatch(
      "opportunity",
      "opp-vol",
      "opportunity_status_match_enum",
      ["opp-vol-past", "opp-vol-unmatched"],
    ),
    [opportunityIds],
  );
}

const CHANGES_RECORDSET = `jsonb_to_recordset($1::jsonb) AS c(
  "volunteerId" int, "opportunityId" int, "from" text, "to" text, "matchedOn" date
)`;

interface ChangedRow {
  volunteerId: number;
  opportunityId: number;
}

interface SkippedRow {
  volunteerId: number;
  opportunityId: number;
  status: string | null;
  to: string;
}

export async function applyLegacyMatchChanges(
  queryRunner: QueryRunner,
  changes: LegacyMatchChange[],
): Promise<{ changed: number; skipped: string[] }> {
  const recordset = JSON.stringify(
    changes.map(([volunteerId, opportunityId, from, to, matchedOn]) => ({
      volunteerId,
      opportunityId,
      from,
      to,
      matchedOn: matchedOn ?? null,
    })),
  );

  const [updated]: [ChangedRow[], number] = await queryRunner.query(
    `WITH target AS (
       SELECT ov.id, c."to", c."matchedOn" IS NOT NULL AS dated,
              COALESCE(c."matchedOn" + time '12:00', GREATEST(o.created_at, v.created_at)) AS changed_on
         FROM ${CHANGES_RECORDSET}
         JOIN opportunity_volunteer ov
           ON ov.volunteer_id = c."volunteerId" AND ov.opportunity_id = c."opportunityId"
          AND ov.status::text = c."from"
         JOIN opportunity o ON o.id = ov.opportunity_id
         JOIN volunteer v ON v.id = ov.volunteer_id
     )
     UPDATE opportunity_volunteer ov
        SET status = target."to"::opportunity_volunteer_status_enum,
            created_at = CASE WHEN target.dated THEN target.changed_on
                              ELSE LEAST(ov.created_at, target.changed_on) END,
            updated_at = target.changed_on
       FROM target
      WHERE ov.id = target.id
  RETURNING ov.volunteer_id AS "volunteerId", ov.opportunity_id AS "opportunityId"`,
    [recordset],
  );

  const changedPairs = new Set(
    updated.map((row) => `${row.volunteerId}/${row.opportunityId}`),
  );
  const skippedRows: SkippedRow[] = await queryRunner.query(
    `SELECT c."volunteerId", c."opportunityId", ov.status::text AS status, c."to"
       FROM ${CHANGES_RECORDSET}
       LEFT JOIN opportunity_volunteer ov
         ON ov.volunteer_id = c."volunteerId" AND ov.opportunity_id = c."opportunityId"
      WHERE NOT (c."volunteerId" || '/' || c."opportunityId" = ANY($2))`,
    [recordset, [...changedPairs]],
  );

  await recomputeMatchStatuses(
    queryRunner,
    updated.map(({ volunteerId }) => volunteerId),
    updated.map(({ opportunityId }) => opportunityId),
  );

  return {
    changed: updated.length,
    skipped: skippedRows.map(
      ({ volunteerId, opportunityId, status, to }) =>
        `${volunteerId}/${opportunityId}:${status === null ? "missing" : status === to ? "already-done" : status}`,
    ),
  };
}

export type DatedMatchChange = [
  volunteerId: number,
  opportunityId: number,
  from: OpportunityVolunteerStatusType | null,
  to: OpportunityVolunteerStatusType,
  matchedOn: string | null,
  changedOn: string | null,
];

const DATED_CHANGES_RECORDSET = `jsonb_to_recordset($1::jsonb) AS c(
  "volunteerId" int, "opportunityId" int, "from" text, "to" text,
  "matchedOn" date, "changedOn" date
)`;

export async function applyDatedMatchChanges(
  queryRunner: QueryRunner,
  changes: DatedMatchChange[],
): Promise<{ created: number; changed: number; skipped: string[] }> {
  const recordset = JSON.stringify(
    changes.map(
      ([volunteerId, opportunityId, from, to, matchedOn, changedOn]) => ({
        volunteerId,
        opportunityId,
        from,
        to,
        matchedOn,
        changedOn,
      }),
    ),
  );

  const inserted: (ChangedRow & { id: number })[] = await queryRunner.query(
    `INSERT INTO opportunity_volunteer (volunteer_id, opportunity_id, status, created_at, updated_at)
     SELECT c."volunteerId", c."opportunityId", c."to"::opportunity_volunteer_status_enum,
            COALESCE(c."matchedOn", c."changedOn") + time '12:00',
            COALESCE(c."changedOn", c."matchedOn") + time '12:00'
       FROM ${DATED_CHANGES_RECORDSET}
       JOIN opportunity o ON o.id = c."opportunityId"
       JOIN volunteer v ON v.id = c."volunteerId"
      WHERE c."from" IS NULL
        AND COALESCE(c."matchedOn", c."changedOn") IS NOT NULL
     ON CONFLICT (opportunity_id, volunteer_id) DO NOTHING
     RETURNING id, volunteer_id AS "volunteerId", opportunity_id AS "opportunityId"`,
    [recordset],
  );

  const [updated]: [ChangedRow[], number] = await queryRunner.query(
    `WITH target AS (
       SELECT ov.id, c."to", c."matchedOn" + time '12:00' AS matched_on,
              COALESCE(COALESCE(c."changedOn", c."matchedOn") + time '12:00',
                       GREATEST(o.created_at, v.created_at)) AS changed_on
         FROM ${DATED_CHANGES_RECORDSET}
         JOIN opportunity_volunteer ov
           ON ov.volunteer_id = c."volunteerId" AND ov.opportunity_id = c."opportunityId"
          AND (c."from" IS NULL OR ov.status::text = c."from")
         JOIN opportunity o ON o.id = ov.opportunity_id
         JOIN volunteer v ON v.id = ov.volunteer_id
        WHERE NOT (ov.id = ANY($2::int[]))
     )
     UPDATE opportunity_volunteer ov
        SET status = target."to"::opportunity_volunteer_status_enum,
            created_at = COALESCE(target.matched_on, LEAST(ov.created_at, target.changed_on)),
            updated_at = target.changed_on
       FROM target
      WHERE ov.id = target.id
  RETURNING ov.volunteer_id AS "volunteerId", ov.opportunity_id AS "opportunityId"`,
    [recordset, inserted.map(({ id }) => id)],
  );

  const touched = [...inserted, ...updated];
  const touchedPairs = touched.map(
    ({ volunteerId, opportunityId }) => `${volunteerId}/${opportunityId}`,
  );
  const skippedRows: SkippedRow[] = await queryRunner.query(
    `SELECT c."volunteerId", c."opportunityId", ov.status::text AS status, c."to"
       FROM ${DATED_CHANGES_RECORDSET}
       LEFT JOIN opportunity_volunteer ov
         ON ov.volunteer_id = c."volunteerId" AND ov.opportunity_id = c."opportunityId"
      WHERE NOT (c."volunteerId" || '/' || c."opportunityId" = ANY($2))`,
    [recordset, touchedPairs],
  );

  await recomputeMatchStatuses(
    queryRunner,
    touched.map(({ volunteerId }) => volunteerId),
    touched.map(({ opportunityId }) => opportunityId),
  );

  const touchedSet = new Set(touchedPairs);
  const ACTIVE = OpportunityVolunteerStatusType.ACTIVE;
  await syncEngagementWithoutLog(queryRunner, [
    ...new Set(
      changes
        .filter(
          ([volunteerId, opportunityId, from, to]) =>
            touchedSet.has(`${volunteerId}/${opportunityId}`) &&
            (from === ACTIVE || to === ACTIVE),
        )
        .map(([volunteerId]) => volunteerId),
    ),
  ]);

  return {
    created: inserted.length,
    changed: updated.length,
    skipped: skippedRows.map(
      ({ volunteerId, opportunityId, status }) =>
        `${volunteerId}/${opportunityId}:${status ?? "missing"}`,
    ),
  };
}

// Same outcome as syncVolunteerEngagement, without the activity-log entry.
async function syncEngagementWithoutLog(
  queryRunner: QueryRunner,
  volunteerIds: number[],
): Promise<void> {
  const { manager } = queryRunner;
  for (const volunteerId of volunteerIds) {
    const [{ hasActive }]: { hasActive: boolean }[] = await queryRunner.query(
      `SELECT EXISTS (
         SELECT 1 FROM opportunity_volunteer
          WHERE volunteer_id = $1 AND status = $2
       ) AS "hasActive"`,
      [volunteerId, OpportunityVolunteerStatusType.ACTIVE],
    );
    if (hasActive) {
      if (!(await isVolunteerDeactivated(manager, volunteerId))) {
        await queryRunner.query(
          `UPDATE volunteer SET status_engagement = $2, date_return = NULL WHERE id = $1`,
          [volunteerId, VolunteerStateEngagementType.ACTIVE],
        );
      }
    } else if (!(await hasRecentOnetimerMatch(manager, volunteerId))) {
      await queryRunner.query(
        `UPDATE volunteer SET status_engagement = $3 WHERE id = $1 AND status_engagement = $2`,
        [
          volunteerId,
          VolunteerStateEngagementType.ACTIVE,
          VolunteerStateEngagementType.AVAILABLE,
        ],
      );
    }
  }
}
