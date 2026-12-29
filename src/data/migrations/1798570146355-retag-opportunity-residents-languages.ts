import { MigrationInterface, QueryRunner } from "typeorm";

const OPPORTUNITY_DEALS = `SELECT "deal_id" FROM "public"."opportunity" WHERE "deal_id" IS NOT NULL`;

export class RetagOpportunityResidentsLanguages1798570146355
  implements MigrationInterface
{
  name = "RetagOpportunityResidentsLanguages1798570146355";

  static retagSql(dealIds = OPPORTUNITY_DEALS): string[] {
    const table = `"public"."deal_language"`;
    const isResidents = (alias: string) => `(
      ${alias}."purpose" = 'translation'
      OR (${alias}."purpose" = 'general' AND ${alias}."language_id" NOT IN (SELECT "id" FROM "public"."language" WHERE "iso_code" IN ('de', 'en')))
    )`;
    const proficiencyRank = (alias: string) =>
      `array_position(ARRAY['beginner', 'intermediate', 'advanced', 'fluent', 'native'], ${alias}."proficiency"::text)`;
    const sameLanguage = (alias: string) =>
      `${alias}."deal_id" = dl."deal_id" AND ${alias}."language_id" = dl."language_id"`;
    return [
      `UPDATE ${table} dl SET "proficiency" = (SELECT s."proficiency" FROM ${table} s WHERE ${sameLanguage("s")} AND (s."id" = dl."id" OR ${isResidents("s")}) ORDER BY ${proficiencyRank("s")} DESC NULLS LAST LIMIT 1) WHERE dl."deal_id" IN (${dealIds}) AND dl."purpose" IN ('recipient', 'translation')`,
      `DELETE FROM ${table} dl WHERE dl."deal_id" IN (${dealIds}) AND ${isResidents("dl")} AND EXISTS (SELECT 1 FROM ${table} r WHERE ${sameLanguage("r")} AND r."purpose" = 'recipient')`,
      `DELETE FROM ${table} dl WHERE dl."deal_id" IN (${dealIds}) AND dl."purpose" = 'general' AND ${isResidents("dl")} AND EXISTS (SELECT 1 FROM ${table} t WHERE ${sameLanguage("t")} AND t."purpose" = 'translation')`,
      `UPDATE ${table} dl SET "purpose" = 'recipient' WHERE dl."deal_id" IN (${dealIds}) AND ${isResidents("dl")}`,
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
