import { MigrationInterface, QueryRunner } from "typeorm";

export class AddVolunteerLeadFromStatisticsEligibility1796203399731
  implements MigrationInterface
{
  name = "AddVolunteerLeadFromStatisticsEligibility1796203399731";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer" ADD "is_lead_from_statistics_eligible" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer" DROP COLUMN "is_lead_from_statistics_eligible"`,
    );
  }
}
