import { MigrationInterface, QueryRunner } from "typeorm";

export class MatchScheduleFrom1798799247764 implements MigrationInterface {
  name = "MatchScheduleFrom1798799247764";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" ADD "schedule_from" date`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" DROP COLUMN "schedule_from"`,
    );
  }
}
