import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOpportunityAuditLogMatch1797896929913
  implements MigrationInterface
{
  name = "AddOpportunityAuditLogMatch1797896929913";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_audit_log" ADD "match" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_audit_log" DROP COLUMN "match"`,
    );
  }
}
