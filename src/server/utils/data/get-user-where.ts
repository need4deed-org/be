import { UserRole } from "need4deed-sdk";
import { Raw } from "typeorm";
import { escapeLikePattern } from "./person-name-ilike";

const MAX_SEARCH_WORDS = 10;

const FULL_NAME =
  "CONCAT_WS(' ', NULLIF(p.first_name, ''), NULLIF(p.middle_name, ''), NULLIF(p.last_name, ''))";

function searchUserIds(search: string, matchEmail: boolean) {
  const words = search.split(/\s+/).filter(Boolean).slice(0, MAX_SEARCH_WORDS);
  if (words.length === 0) {
    return undefined;
  }
  const params: Record<string, string> = {};
  const conditions = words.map((word, index) => {
    const key = `userSearch${index}`;
    params[key] = `%${escapeLikePattern(word)}%`;
    const byName = `${FULL_NAME} ILIKE :${key}`;
    return matchEmail ? `(u.email ILIKE :${key} OR ${byName})` : byName;
  });
  return Raw(
    (alias) =>
      `${alias} IN (SELECT u.id FROM "public"."user" u ` +
      `LEFT JOIN "public"."person" p ON p.id = u.person_id ` +
      `WHERE ${conditions.join(" AND ")})`,
    params,
  );
}

export function getUserWhere(
  search: string | undefined,
  role: UserRole | undefined,
  matchEmail: boolean,
) {
  const id = search ? searchUserIds(search, matchEmail) : undefined;
  return {
    ...(role ? { role } : {}),
    ...(id ? { id } : {}),
  };
}
