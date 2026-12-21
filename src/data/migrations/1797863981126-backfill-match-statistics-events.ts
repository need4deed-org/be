import { MigrationInterface, QueryRunner } from "typeorm";
import { recordMatchEvents } from "../../server/utils/data/record-statistics-events";
import { MATCH_METRIC } from "../entity/statistics-event.entity";

export class BackfillMatchStatisticsEvents1797863981126
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    const recorded = await recordMatchEvents(queryRunner.manager, null);
    queryRunner.connection.logger.log(
      "info",
      `[match-statistics] backfilled ${recorded} match events`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM statistics_event WHERE metric = $1`, [
      MATCH_METRIC,
    ]);
  }
}
