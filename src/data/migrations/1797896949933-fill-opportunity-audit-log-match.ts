import { MigrationInterface, QueryRunner } from "typeorm";
import { fillOpportunityAuditLogMatch } from "../utils/fill-opportunity-audit-log-match";

export class FillOpportunityAuditLogMatch1797896949933
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    const filled = await fillOpportunityAuditLogMatch(queryRunner);
    queryRunner.connection.logger.log(
      "info",
      `[opportunity-audit-log] filled match on ${filled} entries`,
    );
  }

  // Nothing to undo: the add-column migration's down drops the data.
  public async down(): Promise<void> {}
}
