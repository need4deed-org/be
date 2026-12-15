import { MigrationInterface, QueryRunner } from "typeorm";

export class BackfillVolunteerAuditLogOpportunityId1797371127148
  implements MigrationInterface
{
  name = "BackfillVolunteerAuditLogOpportunityId1797371127148";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "volunteer_audit_log" val
          SET "opportunity_id" = matched.id
         FROM (
           SELECT val_inner.id AS log_id, MIN(oal.opportunity_id) AS id
             FROM "volunteer_audit_log" val_inner
             JOIN "opportunity_audit_log" oal
               ON oal.type = 'match-changed'
              AND oal.occurred_at = val_inner.occurred_at
              AND oal.detail LIKE 'Volunteer #' || val_inner.volunteer_id || ' %'
            WHERE val_inner.type = 'opportunity_status_changed'
              AND val_inner.opportunity_id IS NULL
            GROUP BY val_inner.id
           HAVING COUNT(DISTINCT oal.opportunity_id) = 1
         ) matched
        WHERE val.id = matched.log_id`,
    );
    await queryRunner.query(
      `UPDATE "volunteer_audit_log" val
          SET "opportunity_id" = matched.id
         FROM (
           SELECT val_inner.id AS log_id, MIN(o.id) AS id
             FROM "volunteer_audit_log" val_inner
             JOIN "opportunity_volunteer" ov
               ON ov.volunteer_id = val_inner.volunteer_id
             JOIN "opportunity" o
               ON o.id = ov.opportunity_id
              AND (
                substring(val_inner.detail FROM '(?i)opportunity "(.+)"(?: as | \\(was | \\(imported\\)| status changed|\\.)') = o.title
                OR substring(val_inner.detail FROM '(?i)opportunity "#([0-9]+)"(?: as | \\(was | \\(imported\\)| status changed|\\.)') = o.id::text
              )
            WHERE val_inner.type = 'opportunity_status_changed'
              AND val_inner.opportunity_id IS NULL
            GROUP BY val_inner.id
           HAVING COUNT(DISTINCT o.id) = 1
         ) matched
        WHERE val.id = matched.log_id`,
    );
    await queryRunner.query(
      `UPDATE "volunteer_audit_log" val
          SET "opportunity_id" = o.id
         FROM "opportunity" o
        WHERE val.type = 'opportunity_status_changed'
          AND val.opportunity_id IS NULL
          AND val.detail ~* 'opportunity "#[0-9]+"'
          AND o.id = substring(val.detail FROM '(?i)opportunity "#([0-9]+)"(?: as | \\(was | \\(imported\\)| status changed|\\.)')::integer`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {}
}
