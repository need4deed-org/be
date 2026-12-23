import { QueryRunner } from "typeorm";
import { MATCH_STATUS_PATTERN as STATUS } from "./fill-volunteer-audit-log-match";

const VOLUNTEER = "^Volunteer #([0-9]{1,9}) ";
const LINKED = `${VOLUNTEER}linked(?: as ${STATUS})?\\.$`;
const REMOVED = `${VOLUNTEER}removed \\(was ${STATUS}\\)\\.$`;
const STATUS_CHANGED = `${VOLUNTEER}match status changed(?: from ${STATUS})? to ${STATUS}\\.$`;

export async function fillOpportunityAuditLogMatch(
  queryRunner: QueryRunner,
  opportunityIds?: number[],
): Promise<number> {
  const [, filled] = await queryRunner.query(
    `WITH entry AS (
       SELECT o.id,
              regexp_match(o.detail, $1) AS l,
              regexp_match(o.detail, $2) AS r,
              regexp_match(o.detail, $3) AS s
       FROM opportunity_audit_log o
       WHERE o.type = 'match-changed'
         AND o.match IS NULL
         AND ($4::int[] IS NULL OR o.opportunity_id = ANY($4::int[]))
     ), parsed AS (
       SELECT id,
              CASE WHEN l IS NOT NULL THEN 'linked'
                   WHEN r IS NOT NULL THEN 'removed'
                   ELSE 'status-changed' END AS kind,
              coalesce(l[1], r[1], s[1])::int AS volunteer_id,
              coalesce(r[2], s[2]) AS from_status,
              coalesce(l[2], s[3]) AS to_status
       FROM entry
       WHERE coalesce(l, r, s) IS NOT NULL
     )
     UPDATE opportunity_audit_log o
     SET match = jsonb_strip_nulls(jsonb_build_object(
       'kind', p.kind,
       'volunteerId', p.volunteer_id,
       'from', p.from_status,
       'to', p.to_status
     ))
     FROM parsed p
     WHERE o.id = p.id`,
    [LINKED, REMOVED, STATUS_CHANGED, opportunityIds ?? null],
  );
  return filled;
}
