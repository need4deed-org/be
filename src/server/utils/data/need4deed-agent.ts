import { FastifyRequest } from "fastify";
import { EntityManager } from "typeorm";

const NEED4DEED_HOST = "need4deed.org";
const WEBSITE_PREFIX_PATTERN = "^(https?://)?(www\\.)?";

let cachedNeed4deedAgentId: number | undefined;

export async function findNeed4deedAgentId(
  manager: EntityManager,
): Promise<number | null> {
  const rows: { id: number }[] = await manager.query(
    `SELECT id FROM agent
      WHERE split_part(
              split_part(regexp_replace(lower(trim(website)), $1, ''), '/', 1),
              ':', 1) = $2
      ORDER BY id
      LIMIT 1`,
    [WEBSITE_PREFIX_PATTERN, NEED4DEED_HOST],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

export async function getNeed4deedAgentId(
  request: FastifyRequest,
): Promise<number | null> {
  if (cachedNeed4deedAgentId !== undefined) {
    return cachedNeed4deedAgentId;
  }
  const id = await findNeed4deedAgentId(
    request.server.db.agentRepository.manager,
  );
  if (id !== null) {
    cachedNeed4deedAgentId = id;
  }
  return id;
}
