import { MigrationInterface, QueryRunner } from "typeorm";
import { matchValueKeySql } from "../../server/utils/data/record-statistics-events";
import { MATCH_METRIC } from "../entity/statistics-event.entity";

export class BackfillMatchMatchedAt1798723012701 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "public"."opportunity_volunteer" ov
       SET matched_at = COALESCE(
         (SELECT MIN(se.occurred_at)
            FROM "public"."statistics_event" se
           WHERE se.metric = $1
             AND se.value_key = ${matchValueKeySql("ov.opportunity_id", "ov.volunteer_id")}),
         ov.created_at)
       WHERE ov.matched_at IS NULL
         AND ov.status IN ('opp-matched', 'opp-active', 'opp-past')`,
      [MATCH_METRIC],
    );
  }

  public async down(): Promise<void> {}
}
