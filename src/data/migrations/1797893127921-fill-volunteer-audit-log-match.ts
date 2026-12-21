import { MigrationInterface, QueryRunner } from "typeorm";
import { fillVolunteerAuditLogMatch } from "../utils/fill-volunteer-audit-log-match";

export class FillVolunteerAuditLogMatch1797893127921
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    const filled = await fillVolunteerAuditLogMatch(queryRunner);
    queryRunner.connection.logger.log(
      "info",
      `[volunteer-audit-log] filled match on ${filled} entries`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE volunteer_audit_log SET match = NULL WHERE type = 'opportunity_status_changed'`,
    );
  }
}
