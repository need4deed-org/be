import { MigrationInterface, QueryRunner } from "typeorm";

export class AddVolunteerAuditLogMatch1797893119391
  implements MigrationInterface
{
  name = "AddVolunteerAuditLogMatch1797893119391";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" ADD "match" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" DROP COLUMN "match"`,
    );
  }
}
