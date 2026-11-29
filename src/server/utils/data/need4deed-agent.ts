import { FastifyRequest } from "fastify";
import { EntityManager } from "typeorm";
import { BadRequestError } from "../../../config";

const NEED4DEED_HOST = "need4deed.org";
const MISSING_RECHECK_MS = 60_000;

let cachedNeed4deedAgentId: number | undefined;
let missingCheckedAt: number | undefined;

export function isNeed4deedWebsite(
  website: string | null | undefined,
): boolean {
  const host = (website ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)?(www\.)?/, "")
    .split(/[/?#]/)[0]
    .split(":")[0];
  return host === NEED4DEED_HOST;
}

export function assertNotNeed4deedWebsite(
  website: string | null | undefined,
): void {
  if (isNeed4deedWebsite(website)) {
    throw new BadRequestError(`${NEED4DEED_HOST} is need4deed's own website.`);
  }
}

export async function findNeed4deedAgentId(
  manager: EntityManager,
): Promise<number | null> {
  const candidates: { id: number; website: string }[] = await manager.query(
    `SELECT id, website FROM agent WHERE website ILIKE $1 ORDER BY id`,
    [`%${NEED4DEED_HOST}%`],
  );
  const found = candidates.find(({ website }) => isNeed4deedWebsite(website));
  return found ? Number(found.id) : null;
}

export async function getNeed4deedAgentId(
  request: FastifyRequest,
): Promise<number | null> {
  if (cachedNeed4deedAgentId !== undefined) {
    return cachedNeed4deedAgentId;
  }
  if (
    missingCheckedAt !== undefined &&
    Date.now() - missingCheckedAt < MISSING_RECHECK_MS
  ) {
    return null;
  }
  const id = await findNeed4deedAgentId(
    request.server.db.agentRepository.manager,
  );
  if (id === null) {
    missingCheckedAt = Date.now();
  } else {
    cachedNeed4deedAgentId = id;
  }
  return id;
}
