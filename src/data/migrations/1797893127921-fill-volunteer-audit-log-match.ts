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

  // Entries written since carry ids a re-fill can't recover, so nothing is cleared.
  public async down(): Promise<void> {}
}
