import { FastifyRequest } from "fastify";
import { EntityManager } from "typeorm";
import { BadRequestError } from "../../../config";
import logger from "../../../logger";

const NEED4DEED_HOST = "need4deed.org";
const FOUND_RECHECK_MS = 10 * 60_000;
const MISSING_RECHECK_MS = 60_000;

let cached: { id: number | null; checkedAt: number } | undefined;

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
  const found = candidates.filter(({ website }) => isNeed4deedWebsite(website));
  if (found.length > 1) {
    logger.warn(
      `Several agents have need4deed's website (ids: ${found.map(({ id }) => id).join(", ")}); treating none as need4deed's own NGO.`,
    );
    return null;
  }
  return found[0] ? Number(found[0].id) : null;
}

export async function resolveNeed4deedAgentId(
  manager: EntityManager,
): Promise<number | null> {
  const maxAge = cached?.id === null ? MISSING_RECHECK_MS : FOUND_RECHECK_MS;
  if (cached && Date.now() - cached.checkedAt < maxAge) {
    return cached.id;
  }
  const id = await findNeed4deedAgentId(manager);
  cached = { id, checkedAt: Date.now() };
  return id;
}

export function getNeed4deedAgentId(
  request: Pick<FastifyRequest, "server">,
): Promise<number | null> {
  return resolveNeed4deedAgentId(request.server.db.agentRepository.manager);
}

export async function isNgoOwnedVolunteer(
  manager: EntityManager,
  ownerAgentId: number | null | undefined,
): Promise<boolean> {
  if (ownerAgentId === null || ownerAgentId === undefined) {
    return false;
  }
  return ownerAgentId !== (await resolveNeed4deedAgentId(manager));
}
