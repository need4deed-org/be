import { QueryRunner } from "typeorm";

export const MATCH_STATUS_PATTERN = "(opp-[a-z-]+)";
const LINKED = `^Linked to opportunity "(.*)"(?: as ${MATCH_STATUS_PATTERN})?( \\(imported\\))?\\.$`;
const REMOVED = `^Removed from opportunity "(.*)" \\(was ${MATCH_STATUS_PATTERN}\\)\\.$`;
const STATUS_CHANGED = `^Opportunity "(.*)" status changed(?: from ${MATCH_STATUS_PATTERN})? to ${MATCH_STATUS_PATTERN}\\.$`;
const UNTITLED = "^#([0-9]{1,9})$";

export async function fillVolunteerAuditLogMatch(
  queryRunner: QueryRunner,
  volunteerIds?: number[],
): Promise<number> {
  const [, filled] = await queryRunner.query(
    `WITH entry AS (
       SELECT v.id, v.volunteer_id, v.occurred_at,
              regexp_match(v.detail, $1) AS l,
              regexp_match(v.detail, $2) AS r,
              regexp_match(v.detail, $3) AS s
       FROM volunteer_audit_log v
       WHERE v.type = 'opportunity_status_changed'
         AND v.match IS NULL
         AND ($5::int[] IS NULL OR v.volunteer_id = ANY($5::int[]))
     ), parsed AS (
       SELECT id, volunteer_id, occurred_at,
              CASE WHEN l IS NOT NULL THEN 'linked'
                   WHEN r IS NOT NULL THEN 'removed'
                   ELSE 'status-changed' END AS kind,
              coalesce(l[1], r[1], s[1]) AS title,
              coalesce(r[2], s[2]) AS from_status,
              coalesce(l[2], s[3]) AS to_status,
              l[3] IS NOT NULL AS imported
       FROM entry
       WHERE coalesce(l, r, s) IS NOT NULL
     ), untitled AS (
       SELECT p.*,
              CASE WHEN NOT EXISTS (
                     SELECT 1 FROM opportunity op
                     WHERE op.title = p.title
                        OR (op.id = u.id AND op.title IS NOT NULL))
                   THEN u.id END AS untitled_id
       FROM parsed p
       CROSS JOIN LATERAL (SELECT (regexp_match(p.title, $4))[1]::int AS id) u
     ), resolved AS (
       SELECT p.*,
              coalesce(
                (SELECT CASE WHEN count(DISTINCT o.opportunity_id) = 1
                             THEN min(o.opportunity_id) END
                 FROM opportunity_audit_log o
                 WHERE o.occurred_at = p.occurred_at
                   AND o.type = 'match-changed'
                   AND o.detail LIKE 'Volunteer #' || p.volunteer_id || ' %'),
                p.untitled_id
              ) AS opportunity_id
       FROM untitled p
     )
     UPDATE volunteer_audit_log v
     SET match = jsonb_strip_nulls(jsonb_build_object(
       'kind', r.kind,
       'opportunityId', r.opportunity_id,
       'opportunityTitle', CASE WHEN r.untitled_id IS NULL THEN r.title END,
       'from', r.from_status,
       'to', r.to_status,
       'imported', CASE WHEN r.kind = 'linked' THEN r.imported END
     ))
     FROM resolved r
     WHERE v.id = r.id`,
    [LINKED, REMOVED, STATUS_CHANGED, UNTITLED, volunteerIds ?? null],
  );
  return filled;
}
