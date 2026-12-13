import { MigrationInterface, QueryRunner } from "typeorm";

export class IndexDealLanguageDealId1797163242772
  implements MigrationInterface
{
  name = "IndexDealLanguageDealId1797163242772";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_05b9d65ca1e8660a59fd05da9d" ON "deal_language" ("deal_id", "language_id") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_05b9d65ca1e8660a59fd05da9d"`,
    );
  }
}
