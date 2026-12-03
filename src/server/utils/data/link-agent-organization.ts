import { AgentMembershipStatus, AgentRoleType } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { domainOrganizationTitles } from "../../../data/utils/organization-titles";
import logger from "../../../logger";
import { websiteDomainSql } from "./ensure-domain-organization";
import { isFreeEmailDomain } from "./free-email-domains";

type Queryable = Pick<EntityManager, "query"> & {
  transaction?: EntityManager["transaction"];
};

export const VOLUNTEER_GROUP_LOCK_KEY = "volunteer_group_create";

// Staff join Einrichtungen as members; their own Träger mustn't rub off on them.
const STAFF_EMAIL_DOMAINS: ReadonlySet<string> = new Set(["need4deed.org"]);

const emailDomain = (email: string | null | undefined) =>
  email?.includes("@")
    ? email
        .split("@")
        .pop()!
        .trim()
        .toLowerCase()
        .replace(/^www\./, "") || null
    : null;

export async function findDomainOrganizationId(
  db: Queryable,
  domain: string | null,
): Promise<number | null> {
  if (!domain || isFreeEmailDomain(domain) || STAFF_EMAIL_DOMAINS.has(domain)) {
    return null;
  }
  const titles = domainOrganizationTitles(domain);
  if (!titles || titles.length !== 1) {
    return null;
  }
  const rows: { id: number }[] = await db.query(
    `SELECT "id" FROM "organization"
     WHERE ${websiteDomainSql('"website"')} = $1 OR lower("title") = $2`,
    [domain, titles[0].toLowerCase()],
  );
  return rows.length === 1 ? rows[0].id : null;
}

async function getAgentMemberDomains(
  db: Queryable,
  agentId: number,
): Promise<string[][]> {
  const rows: { emails: (string | null)[] }[] = await db.query(
    `SELECT coalesce(array_agg(u."email" ORDER BY u."id") FILTER (WHERE u."email" IS NOT NULL), '{}') AS "emails"
     FROM "agent_person" ap
     LEFT JOIN "user" u ON u."person_id" = ap."person_id"
     WHERE ap."agent_id" = $1 AND ap."status" = $2
     GROUP BY ap."id", ap."role"
     ORDER BY (ap."role" = $3) DESC, ap."id"`,
    [
      agentId,
      AgentMembershipStatus.ACTIVE,
      AgentRoleType.VOLUNTEER_COORDINATOR,
    ],
  );
  return rows.map(({ emails }) =>
    emails.map(emailDomain).filter((d): d is string => !!d),
  );
}

export async function findAgentDomainOrganizationId(
  db: Queryable,
  agentId: number,
): Promise<number | null> {
  const [representativeDomains = [], ...memberDomains] =
    await getAgentMemberDomains(db, agentId);
  for (const domain of representativeDomains) {
    const id = await findDomainOrganizationId(db, domain);
    if (id) {
      return id;
    }
  }
  const memberOrganizationIds = new Set<number>();
  for (const domain of new Set(memberDomains.flat())) {
    const id = await findDomainOrganizationId(db, domain);
    if (id) {
      memberOrganizationIds.add(id);
    }
  }
  return memberOrganizationIds.size === 1
    ? [...memberOrganizationIds][0]
    : null;
}

export async function linkAgentToDomainOrganization(
  db: Queryable,
  agentId: number,
): Promise<boolean> {
  const organizationId = await findAgentDomainOrganizationId(db, agentId);
  if (!organizationId) {
    return false;
  }
  const [{ exists: hasGroupTable } = { exists: false }]: {
    exists: boolean;
  }[] = await db.query(
    `SELECT to_regclass('volunteer_group') IS NOT NULL AS "exists"`,
  );
  if (hasGroupTable) {
    const linkLocked = async (
      tx: Pick<EntityManager, "query">,
    ): Promise<boolean> => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        VOLUNTEER_GROUP_LOCK_KEY,
      ]);
      const [, linked]: [unknown, number] = await tx.query(
        `UPDATE "agent" SET "organization_id" = $1
          WHERE "id" = $2
            AND "organization_id" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM "volunteer_group" WHERE "organization_id" = $1
            )`,
        [organizationId, agentId],
      );
      return linked > 0;
    };
    return typeof db.transaction === "function"
      ? db.transaction((manager) => linkLocked(manager))
      : linkLocked(db);
  }
  const [, linked]: [unknown, number] = await db.query(
    `UPDATE "agent" SET "organization_id" = $1
     WHERE "id" = $2 AND "organization_id" IS NULL`,
    [organizationId, agentId],
  );
  return linked > 0;
}

export async function linkAgentToDomainOrganizationSafely(
  db: Queryable,
  agentId: number,
): Promise<void> {
  try {
    await linkAgentToDomainOrganization(db, agentId);
  } catch (err) {
    logger.warn(
      `link-agent-organization: agent ${agentId} not linked: ${err instanceof Error ? err.message : err}`,
    );
  }
}
