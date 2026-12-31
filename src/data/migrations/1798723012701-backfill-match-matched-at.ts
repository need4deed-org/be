import { MigrationInterface, QueryRunner } from "typeorm";

export class BackfillMatchMatchedAt1798723012701 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "public"."opportunity_volunteer" ov
       SET matched_at = COALESCE(
         (SELECT MIN(se.occurred_at)
            FROM "public"."statistics_event" se
           WHERE se.metric = 'match'
             AND se.value_key = ov.opportunity_id::text || '#' || ov.volunteer_id::text),
         ov.created_at)
       WHERE ov.matched_at IS NULL
         AND ov.status IN ('opp-matched', 'opp-active', 'opp-past')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "public"."opportunity_volunteer" SET matched_at = NULL`,
    );
  }
}
