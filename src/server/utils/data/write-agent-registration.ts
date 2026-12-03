import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentAddressConflict,
  ApiAgentAlreadyRegisteredConflict,
  ApiAgentRegisterNew,
} from "need4deed-sdk";
import { DataSource, EntityManager, FindOptionsWhere, In, Not } from "typeorm";
import { BadRequestError, BaseError, NotFoundError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentLanguage from "../../../data/entity/m2m/agent-language";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import AgentService from "../../../data/entity/m2m/agent-service";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import VolunteerGroup from "../../../data/entity/volunteer-group.entity";
import { AgentPersonSource } from "../../../data/types";
import { normalizePostcode } from "../../../data/utils/get-postcode";
import logger from "../../../logger";
import { syncAgentDistrictFromPostcode } from "./add-district-to-agent";
import { claimAgent } from "./claim-agent";
import { createAddress } from "./for-routes";
import { isFreeEmailDomain } from "./free-email-domains";
import { getAgentByAddress } from "./get-agent-by-postcode";
import { isAgentDomainAllowed } from "./is-agent-domain-allowed";
import { isEmailDomainTrusted } from "./is-trusted-domain";
import {
  linkAgentToDomainOrganizationSafely,
  VOLUNTEER_GROUP_LOCK_KEY,
} from "./link-agent-organization";
import { assertNotNeed4deedWebsite } from "./need4deed-agent";

export interface RegisterAgentResult {
  agentId: number;
  membershipStatus: AgentMembershipStatus;
}

export class AgentAddressConflictError extends BaseError {
  constructor(
    public readonly agentId: number,
    agentTitle?: string,
  ) {
    const details: ApiAgentAddressConflict = {
      conflict: "address",
      agentId,
      ...(agentTitle ? { agentTitle } : {}),
    };
    super("An agent at this address already exists.", 409, true, {
      ...details,
    });
  }
}

export class AgentAlreadyRegisteredError extends BaseError {
  constructor(
    public readonly agentId: number,
    public readonly membershipStatus: AgentMembershipStatus,
  ) {
    const details: ApiAgentAlreadyRegisteredConflict = {
      conflict: "registered",
      agentId,
      membershipStatus,
    };
    super(
      "Agent registration already completed or awaiting approval.",
      409,
      true,
      { ...details },
    );
  }
}

export async function findRegistrationMembership(
  personId: number,
  {
    manager = dataSource,
    relations = [],
  }: { manager?: DataSource | EntityManager; relations?: string[] } = {},
): Promise<AgentPerson | null> {
  const memberships = await manager.getRepository(AgentPerson).find({
    where: { personId, role: AgentRoleType.VOLUNTEER_COORDINATOR },
    relations,
    order: { id: "ASC" },
  });
  return (
    memberships.find((m) => m.status === AgentMembershipStatus.ACTIVE) ??
    memberships[0] ??
    null
  );
}

// Serializes concurrent submissions so they can't both pass the check.
export async function lockRegistration(
  personId: number,
  manager: EntityManager,
): Promise<void> {
  await manager.query(
    "SELECT pg_advisory_xact_lock(hashtext('agent-register'), $1)",
    [personId],
  );
}

async function assertNotRegistered(
  personId: number,
  manager: EntityManager,
): Promise<void> {
  await lockRegistration(personId, manager);
  const membership = await findRegistrationMembership(personId, { manager });
  if (membership) {
    throw new AgentAlreadyRegisteredError(
      membership.agentId,
      membership.status,
    );
  }
}

// Only registrants who would join as ACTIVE may learn the NGO's name — the
// same rule as the registration search.
async function getTitleVisibleToRegistrant(
  agent: Agent,
  registrantEmail: string | undefined,
  manager: DataSource | EntityManager,
): Promise<string | undefined> {
  if (!registrantEmail || agent.unclaimed) {
    return undefined;
  }
  try {
    const status = await resolveJoinStatus(agent.id, registrantEmail, manager);
    return status === AgentMembershipStatus.ACTIVE ? agent.title : undefined;
  } catch (error) {
    // Never turn the 409 into a 500; the conflict just goes out unnamed.
    logger.warn(
      `register-agent: conflict title lookup failed for agent ${agent.id}: ${error}`,
    );
    return undefined;
  }
}

async function assertNoAddressConflict(
  { addressStreet, addressPostcode, confirmSharedAddress }: ApiAgentRegisterNew,
  manager: DataSource | EntityManager = dataSource,
  registrantEmail?: string,
): Promise<void> {
  if (confirmSharedAddress || !addressStreet || !addressPostcode) {
    return;
  }
  const agents = await manager.getRepository(Agent).find({
    where: { engagementStatus: Not(AgentEngagementStatusType.INACTIVE) },
    relations: ["address.postcode", "agentPostcode.postcode"],
  });
  const match = getAgentByAddress(
    agents,
    addressStreet,
    normalizePostcode(addressPostcode),
  );
  if (match) {
    throw new AgentAddressConflictError(
      match.id,
      await getTitleVisibleToRegistrant(match, registrantEmail, manager),
    );
  }
}

async function createBareAgent(
  input: ApiAgentRegisterNew,
  manager: EntityManager,
  unclaimed = false,
): Promise<Agent> {
  const address =
    input.addressStreet && input.addressPostcode
      ? await createAddress(
          { street: input.addressStreet },
          { value: input.addressPostcode },
          manager,
        )
      : null;

  assertNotNeed4deedWebsite(input.website);
  const newAgent = new Agent({
    title: input.title,
    organizationId: input.organizationId,
    agentTypeId: input.typeId ?? undefined,
    info: input.info ?? undefined,
    website: input.website ?? undefined,
    addressId: address?.id,
    unclaimed,
  });
  if (address || input.addressPostcode) {
    await syncAgentDistrictFromPostcode(
      newAgent,
      address?.postcodeId ??
        ({ value: normalizePostcode(input.addressPostcode!) } as Postcode),
      manager,
    );
  }
  const agent = await manager.getRepository(Agent).save(newAgent);

  if (input.serviceIds?.length) {
    await manager
      .getRepository(AgentService)
      .save(
        input.serviceIds.map(
          (serviceId) => ({ agentId: agent.id, serviceId }) as AgentService,
        ),
      );
  }

  if (input.languages?.length) {
    await manager
      .getRepository(AgentLanguage)
      .save(
        input.languages.map(
          (languageId) => ({ agentId: agent.id, languageId }) as AgentLanguage,
        ),
      );
  }

  return agent;
}

type AgentRegisterInput = ApiAgentRegisterNew & { phone?: string };

export async function createAgentForPerson(
  personId: number,
  input: AgentRegisterInput,
  registrantEmail?: string,
): Promise<RegisterAgentResult> {
  let result!: RegisterAgentResult;

  try {
    await dataSource.manager.transaction(async (manager) => {
      await assertNotRegistered(personId, manager);
      await assertNoAddressConflict(input, manager, registrantEmail);
      const agent = await createBareAgent(input, manager);
      if (input.organizationId !== undefined) {
        await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          VOLUNTEER_GROUP_LOCK_KEY,
        ]);
      }
      const joinsGroupedOrg =
        input.organizationId !== undefined &&
        (await manager
          .getRepository(VolunteerGroup)
          .existsBy({ organizationId: input.organizationId }));
      const membershipStatus = joinsGroupedOrg
        ? AgentMembershipStatus.PENDING
        : AgentMembershipStatus.ACTIVE;

      await manager.getRepository(AgentPerson).save(
        new AgentPerson({
          agentId: agent.id,
          personId,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: membershipStatus,
        }),
      );

      if (input.phone) {
        await manager
          .getRepository(Person)
          .update({ id: personId }, { phone: input.phone });
      }

      result = {
        agentId: agent.id,
        membershipStatus,
      };
    });
  } catch (err) {
    throw toRegisterAgentError(err, input);
  }
  await linkAgentToDomainOrganizationSafely(dataSource.manager, result.agentId);

  return result;
}

export async function createAgent(
  input: ApiAgentRegisterNew,
): Promise<{ agentId: number }> {
  await assertNoAddressConflict(input);

  let agentId!: number;

  try {
    await dataSource.manager.transaction(async (manager) => {
      const agent = await createBareAgent(input, manager, true);
      agentId = agent.id;
    });
  } catch (err) {
    throw toRegisterAgentError(err, input);
  }

  return { agentId };
}

export async function resolveJoinStatus(
  agentId: number,
  registrantEmail: string,
  manager: DataSource | EntityManager = dataSource,
  exceptPersonId?: number,
): Promise<AgentMembershipStatus> {
  const agent = await manager.getRepository(Agent).findOne({
    select: { id: true, engagementStatus: true, organizationId: true },
    where: { id: agentId },
  });
  if (agent?.engagementStatus === AgentEngagementStatusType.INACTIVE) {
    return AgentMembershipStatus.PENDING;
  }
  const groupWhere: FindOptionsWhere<VolunteerGroup>[] = [{ agentId }];
  if (agent?.organizationId !== null && agent?.organizationId !== undefined) {
    groupWhere.push({ organizationId: agent.organizationId });
  }
  if (await manager.getRepository(VolunteerGroup).existsBy(groupWhere)) {
    return AgentMembershipStatus.PENDING;
  }

  const allowed = await isAgentDomainAllowed(
    registrantEmail,
    async (domain) => {
      const members = await manager.getRepository(AgentPerson).find({
        where: { agentId, status: AgentMembershipStatus.ACTIVE },
        relations: ["person", "person.users"],
      });
      return members.some(
        (member) =>
          (exceptPersonId === undefined ||
            member.personId !== exceptPersonId) &&
          isMemberOnDomain(member, domain),
      );
    },
    manager,
  );

  return allowed ? AgentMembershipStatus.ACTIVE : AgentMembershipStatus.PENDING;
}

// only reviewed ACTIVE members vouch: PENDING rows and memberships made by the anonymous form are not
function isMemberOnDomain(member: AgentPerson, domain: string): boolean {
  if (member.source === AgentPersonSource.PUBLIC_FORM) {
    return false;
  }
  const suffix = `@${domain}`;
  const personEmail = member.person?.email;
  if (personEmail) {
    return personEmail.toLowerCase().endsWith(suffix);
  }
  return (member.person?.users ?? []).some((user) =>
    user.email?.toLowerCase().endsWith(suffix),
  );
}

async function filterOutGroupedAgentIds(agentIds: number[]): Promise<number[]> {
  if (agentIds.length === 0) {
    return [];
  }
  const agents = await dataSource.getRepository(Agent).find({
    select: { id: true, organizationId: true },
    where: { id: In(agentIds) },
  });
  const orgIds = [
    ...new Set(
      agents
        .map((agent) => agent.organizationId)
        .filter(
          (orgId): orgId is number => orgId !== null && orgId !== undefined,
        ),
    ),
  ];
  const groupWhere: FindOptionsWhere<VolunteerGroup>[] = [
    { agentId: In(agentIds) },
  ];
  if (orgIds.length > 0) {
    groupWhere.push({ organizationId: In(orgIds) });
  }
  const groups = await dataSource.getRepository(VolunteerGroup).find({
    select: { agentId: true, organizationId: true },
    where: groupWhere,
  });
  if (groups.length === 0) {
    return agentIds;
  }
  const groupedAgentIds = new Set(
    groups
      .map((group) => group.agentId)
      .filter((id): id is number => id !== null && id !== undefined),
  );
  const groupedOrgIds = new Set(
    groups
      .map((group) => group.organizationId)
      .filter((id): id is number => id !== null && id !== undefined),
  );
  const agentOrgMap = new Map(
    agents.map((agent) => [agent.id, agent.organizationId]),
  );
  return agentIds.filter((id) => {
    if (groupedAgentIds.has(id)) {
      return false;
    }
    const orgId = agentOrgMap.get(id);
    return orgId === null || orgId === undefined || !groupedOrgIds.has(orgId);
  });
}

// Batch form of resolveJoinStatus's domain check, for callers that already
// filtered out unclaimed/INACTIVE agents: which of agentIds would the
// registrant JOIN as ACTIVE.
export async function getAgentIdsJoinableAsActive(
  registrantEmail: string,
  agentIds: number[],
): Promise<Set<number>> {
  const domain = (registrantEmail || "").split("@").pop()?.toLowerCase();
  if (!domain || agentIds.length === 0) {
    return new Set();
  }
  const trusted = await isEmailDomainTrusted(registrantEmail);
  if (!trusted && isFreeEmailDomain(domain)) {
    return new Set();
  }
  const eligibleAgentIds = await filterOutGroupedAgentIds(agentIds);
  if (eligibleAgentIds.length === 0) {
    return new Set();
  }
  if (trusted) {
    return new Set(eligibleAgentIds);
  }

  const members = await dataSource.getRepository(AgentPerson).find({
    where: {
      agentId: In(eligibleAgentIds),
      status: AgentMembershipStatus.ACTIVE,
    },
    relations: ["person", "person.users"],
  });
  return new Set(
    members
      .filter((member) => isMemberOnDomain(member, domain))
      .map((member) => member.agentId),
  );
}

export async function joinAgent(
  personId: number,
  agentId: number,
  registrantEmail: string,
): Promise<RegisterAgentResult> {
  let status!: AgentMembershipStatus;

  await dataSource.manager.transaction(async (manager) => {
    await assertNotRegistered(personId, manager);
    const agent = await manager
      .getRepository(Agent)
      .findOne({ select: { id: true }, where: { id: agentId } });
    if (!agent) {
      throw new NotFoundError(`Agent (id:${agentId}) not found.`);
    }
    await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      VOLUNTEER_GROUP_LOCK_KEY,
    ]);
    status = await resolveJoinStatus(agentId, registrantEmail, manager);
    await manager.getRepository(AgentPerson).save(
      new AgentPerson({
        agentId,
        personId,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status,
      }),
    );
    if (status === AgentMembershipStatus.ACTIVE) {
      await claimAgent(agentId, manager);
    }
  });
  if (status === AgentMembershipStatus.ACTIVE) {
    await linkAgentToDomainOrganizationSafely(dataSource.manager, agentId);
  }

  return { agentId, membershipStatus: status };
}

function toRegisterAgentError(
  err: unknown,
  input: ApiAgentRegisterNew,
): unknown {
  return classifyRegisterAgentConflict(err) === "organization"
    ? new BadRequestError(
        `Organization (id:${input.organizationId}) not found.`,
      )
    : err;
}

export function classifyRegisterAgentConflict(
  err: unknown,
): "organization" | null {
  const e = err as { code?: string; detail?: string };
  if (!e?.detail) {
    return null;
  }
  if (e.code === "23503" && e.detail.includes("organization_id")) {
    return "organization";
  }
  return null;
}
