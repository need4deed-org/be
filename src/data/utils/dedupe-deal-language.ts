export const dedupeDealLanguageSql = (table = `"public"."deal_language"`) => [
  `UPDATE ${table} SET "purpose" = 'general' WHERE "purpose" IS NULL`,
  `DELETE FROM ${table} WHERE "id" IN (SELECT "id" FROM (SELECT "id", ROW_NUMBER() OVER (PARTITION BY "deal_id", "language_id", "purpose" ORDER BY "proficiency" IS NULL, "id") AS "rank" FROM ${table}) ranked WHERE "rank" > 1)`,
];
