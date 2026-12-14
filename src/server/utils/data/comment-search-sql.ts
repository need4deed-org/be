import { EntityTableName } from "need4deed-sdk";

export const commentMatch = (
  entityType: EntityTableName,
  idColumn: string,
  { excludeStaffAuthors = false }: { excludeStaffAuthors?: boolean } = {},
) =>
  `EXISTS (SELECT 1 FROM comment c WHERE c.entity_type = '${entityType}' AND c.entity_id = ${idColumn} AND c.text ILIKE :searchPattern${
    excludeStaffAuthors
      ? ` AND NOT EXISTS (SELECT 1 FROM "public"."user" u WHERE u.id = c.user_id AND u.role::text = ANY(:commentSearchStaffRoles))`
      : ""
  })`;
