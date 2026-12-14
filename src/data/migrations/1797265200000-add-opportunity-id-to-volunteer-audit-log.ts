import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOpportunityIdToVolunteerAuditLog1797265200000
  implements MigrationInterface
{
  name = "AddOpportunityIdToVolunteerAuditLog1797265200000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" ADD "opportunity_id" integer`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_40e8eeab2757a79e41bdce558a" ON "volunteer_audit_log" ("opportunity_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" ADD CONSTRAINT "FK_40e8eeab2757a79e41bdce558a6" FOREIGN KEY ("opportunity_id") REFERENCES "opportunity"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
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
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" DROP CONSTRAINT "FK_40e8eeab2757a79e41bdce558a6"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_40e8eeab2757a79e41bdce558a"`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" DROP COLUMN "opportunity_id"`,
    );
  }
}
