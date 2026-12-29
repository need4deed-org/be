import { MigrationInterface, QueryRunner } from "typeorm";

const OPPORTUNITY_DEALS = `SELECT "deal_id" FROM "public"."opportunity" WHERE "deal_id" IS NOT NULL`;

export class RetagOpportunityResidentsLanguages1798570146355
  implements MigrationInterface
{
  name = "RetagOpportunityResidentsLanguages1798570146355";

  static retagSql(dealIds = OPPORTUNITY_DEALS): string[] {
    const table = `"public"."deal_language"`;
    const residentsSource = `(
      dl."purpose" = 'translation'
      OR (dl."purpose" = 'general' AND dl."language_id" NOT IN (SELECT "id" FROM "public"."language" WHERE "iso_code" IN ('de', 'en')))
    )`;
    return [
      `DELETE FROM ${table} dl WHERE dl."deal_id" IN (${dealIds}) AND ${residentsSource} AND EXISTS (SELECT 1 FROM ${table} r WHERE r."deal_id" = dl."deal_id" AND r."language_id" = dl."language_id" AND r."purpose" = 'recipient')`,
      `DELETE FROM ${table} dl WHERE dl."deal_id" IN (${dealIds}) AND dl."purpose" = 'general' AND ${residentsSource} AND EXISTS (SELECT 1 FROM ${table} t WHERE t."deal_id" = dl."deal_id" AND t."language_id" = dl."language_id" AND t."purpose" = 'translation')`,
      `UPDATE ${table} dl SET "purpose" = 'recipient' WHERE dl."deal_id" IN (${dealIds}) AND ${residentsSource}`,
    ];
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "public"."deal_language" IN SHARE ROW EXCLUSIVE MODE`,
    );
    for (const sql of RetagOpportunityResidentsLanguages1798570146355.retagSql()) {
      await queryRunner.query(sql);
    }
  }

  public async down(): Promise<void> {}
}
