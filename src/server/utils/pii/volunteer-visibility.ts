import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import {
  And,
  EntityManager,
  Equal,
  FindOptionsWhere,
  In,
  Not,
  Raw,
} from "typeorm";
import { NotFoundError } from "../../../config";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { isStaffRole } from "../data/is-staff-role";
import { getSharingPeerAgentIds } from "../data/live-sharing-agents";
import { maskVolunteerIdentities } from "../data/mask-inactive-agent";
import { andIntoWhere } from "../data/merge-into-where";
import {
  getNeed4deedAgentId,
  resolveNeed4deedAgentId,
} from "../data/need4deed-agent";
import { ngoOwnerId } from "../data/platform-pool";
import { resolveCallerMask } from "./pre-serialization";
import { CallerVisibility } from "./visible-persons";

type VolunteerOwnership = {
  ownerAgentId: number | null;
  personId: number | null;
};

export type StaffVolunteerScope = { need4deedAgentId: number | null };

const withSharingOwners = new WeakSet<CallerVisibility>();

export async function resolveStaffVolunteerScope(
  request: FastifyRequest,
): Promise<StaffVolunteerScope | null> {
  if (!isStaffRole(request.authUser?.role)) {
    return null;
  }
  return { need4deedAgentId: await getNeed4deedAgentId(request) };
}

export function isHiddenFromStaff(
  { ownerAgentId }: Pick<VolunteerOwnership, "ownerAgentId">,
  { need4deedAgentId }: StaffVolunteerScope,
): boolean {
  return ownerAgentId !== null && ownerAgentId !== need4deedAgentId;
}

export async function resolveVolunteerVisibility(
  request: FastifyRequest,
): Promise<CallerVisibility | null> {
  const visibility = await resolveCallerMask(request);
  if (
    !visibility ||
    visibility.role !== UserRole.AGENT ||
    visibility.agentIds.size === 0 ||
    visibility.excludePlatformPool ||
    withSharingOwners.has(visibility)
  ) {
    return visibility;
  }
  withSharingOwners.add(visibility);
  const sharing = await getSharingPeerAgentIds(request, [
    ...visibility.agentIds,
  ]);
  sharing.forEach((id) => visibility.ownerAgentIds.add(id));
  return visibility;
}

export async function applyStaffVolunteerScope(
  request: FastifyRequest,
  where: FindOptionsWhere<Volunteer>,
): Promise<void> {
  const scope = await resolveStaffVolunteerScope(request);
  if (scope) {
    andIntoWhere(
      where,
      "ownerAgentId",
      Raw((column) => `(${column} IS NULL OR ${column} = :staffVisibleOwner)`, {
        staffVisibleOwner: scope.need4deedAgentId,
      }),
    );
  }
}

export async function findHiddenFromStaff(
  request: FastifyRequest,
  volunteerIds: number[],
): Promise<Set<number>> {
  const scope = await resolveStaffVolunteerScope(request);
  if (!scope || volunteerIds.length === 0) {
    return new Set();
  }
  const volunteers = await request.server.db.volunteerRepository.find({
    select: { id: true, ownerAgentId: true },
    where: { id: In(volunteerIds) },
  });
  return new Set(
    volunteers
      .filter((volunteer) => isHiddenFromStaff(volunteer, scope))
      .map(({ id }) => id),
  );
}

export async function assertNotHiddenFromStaff(
  request: FastifyRequest,
  volunteerId: number,
): Promise<void> {
  if ((await findHiddenFromStaff(request, [volunteerId])).has(volunteerId)) {
    throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
  }
}

export async function maskMatchesHiddenFromStaff(
  request: FastifyRequest,
  opportunityVolunteers: OpportunityVolunteer[],
): Promise<void> {
  const scope = await resolveStaffVolunteerScope(request);
  if (!scope) {
    return;
  }
  maskVolunteerIdentities(
    opportunityVolunteers.filter(
      ({ volunteer }) => volunteer && isHiddenFromStaff(volunteer, scope),
    ),
  );
}

export async function findPersonsHiddenFromStaff(
  request: FastifyRequest,
  personIds: number[],
): Promise<Set<number>> {
  const scope = await resolveStaffVolunteerScope(request);
  if (!scope || personIds.length === 0) {
    return new Set();
  }
  const volunteers = await request.server.db.volunteerRepository.find({
    select: { id: true, personId: true, ownerAgentId: true },
    where: { personId: In(personIds) },
  });
  const visible = new Set(
    volunteers
      .filter((volunteer) => !isHiddenFromStaff(volunteer, scope))
      .map(({ personId }) => personId),
  );
  return new Set(
    volunteers
      .map(({ personId }) => personId)
      .filter((personId) => !visible.has(personId)),
  );
}

// volunteers and plain users only ever see their own profile, never the pool
export function isSelfOnlyRole(role: UserRole | undefined): boolean {
  return role === UserRole.VOLUNTEER || role === UserRole.USER;
}

export function isVolunteerVisible(
  volunteer: VolunteerOwnership,
  visibility: CallerVisibility | null,
): boolean {
  if (!visibility) {
    return true;
  }
  const ownerAgentId = ngoOwnerId(
    volunteer.ownerAgentId,
    visibility.need4deedAgentId,
  );
  if (!ownerAgentId) {
    return (
      !visibility.excludePlatformPool ||
      (volunteer.personId !== null &&
        visibility.personIds.has(volunteer.personId))
    );
  }
  return (
    visibility.ownerAgentIds.has(ownerAgentId) ||
    (volunteer.personId !== null &&
      visibility.personIds.has(volunteer.personId))
  );
}

export async function isVolunteerVisibleToCaller(
  request: FastifyRequest,
  volunteerId: number,
): Promise<boolean> {
  const user = request.authUser;
  if (!user || isSelfOnlyRole(user.role)) {
    if (!user?.personId) {
      return false;
    }
    return request.server.db.volunteerRepository.existsBy({
      id: volunteerId,
      personId: user.personId,
    });
  }
  const [visibility, staffScope] = await Promise.all([
    resolveVolunteerVisibility(request),
    resolveStaffVolunteerScope(request),
  ]);
  if (!visibility && !staffScope) {
    return true;
  }
  const volunteer = await request.server.db.volunteerRepository.findOne({
    select: { id: true, ownerAgentId: true, personId: true },
    where: { id: volunteerId },
  });
  if (!volunteer) {
    return false;
  }
  if (staffScope) {
    return !isHiddenFromStaff(volunteer, staffScope);
  }
  if (isVolunteerVisible(volunteer, visibility)) {
    return true;
  }
  if (
    visibility &&
    visibility.role === UserRole.AGENT &&
    visibility.agentIds.size > 0
  ) {
    return request.server.db.opportunityVolunteerRepository.exists({
      where: {
        volunteerId,
        status: OpportunityVolunteerStatusType.PAST,
        opportunity: {
          agentId: In([...visibility.agentIds]),
          agent: { engagementStatus: Not(AgentEngagementStatusType.INACTIVE) },
        },
      },
    });
  }
  return false;
}

export async function assertVolunteerVisible(
  request: FastifyRequest,
  volunteerId: number,
): Promise<void> {
  if (!(await isVolunteerVisibleToCaller(request, volunteerId))) {
    throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
  }
}

const hiddenPersonSql = (personColumn: string) =>
  `(EXISTS (SELECT 1 FROM volunteer hv WHERE hv.person_id = ${personColumn}) AND NOT EXISTS (SELECT 1 FROM volunteer sv WHERE sv.person_id = ${personColumn} AND (sv.owner_agent_id IS NULL OR sv.owner_agent_id = :staffVisibleOwner)) AND NOT EXISTS (SELECT 1 FROM "public"."user" su WHERE su.person_id = ${personColumn} AND su.role <> :hiddenVolunteerRole) AND NOT EXISTS (SELECT 1 FROM agent_person ap WHERE ap.person_id = ${personColumn} AND ap.status = :activeMembership))`;

const hiddenPersonParams = ({ need4deedAgentId }: StaffVolunteerScope) => ({
  staffVisibleOwner: need4deedAgentId,
  hiddenVolunteerRole: UserRole.VOLUNTEER,
  activeMembership: AgentMembershipStatus.ACTIVE,
});

export async function excludeHiddenPersons(
  request: FastifyRequest,
  where: FindOptionsWhere<Person> | FindOptionsWhere<Person>[],
): Promise<void> {
  const scope = await resolveStaffVolunteerScope(request);
  if (scope) {
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) => `NOT ${hiddenPersonSql(column)}`,
        hiddenPersonParams(scope),
      ),
    );
  }
}

export async function excludeHiddenVolunteerUsers(
  request: FastifyRequest,
  where: FindOptionsWhere<User> | FindOptionsWhere<User>[],
): Promise<void> {
  const scope = await resolveStaffVolunteerScope(request);
  if (scope) {
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) =>
          `${column} NOT IN (SELECT u.id FROM "public"."user" u WHERE u.role = :hiddenVolunteerRole AND ${hiddenPersonSql("u.person_id")})`,
        hiddenPersonParams(scope),
      ),
    );
  }
}

export async function isPersonHiddenFromStaff(
  request: FastifyRequest,
  personId: number,
): Promise<boolean> {
  const scope = await resolveStaffVolunteerScope(request);
  if (!scope) {
    return false;
  }
  return request.server.db.personRepository.exists({
    where: {
      id: And(
        Equal(personId),
        Raw((column) => hiddenPersonSql(column), hiddenPersonParams(scope)),
      ),
    },
  });
}

export async function isNgoOwnedVolunteer(
  manager: EntityManager,
  ownerAgentId: number | null | undefined,
): Promise<boolean> {
  if (ownerAgentId === null || ownerAgentId === undefined) {
    return false;
  }
  return isHiddenFromStaff(
    { ownerAgentId },
    { need4deedAgentId: await resolveNeed4deedAgentId(manager) },
  );
}

const VOLUNTEER_LABEL = /^Volunteer #(\d+)/g;

export async function anonymizeHiddenVolunteerLabels(
  request: FastifyRequest,
  entries: { detail: string }[],
): Promise<void> {
  const ids = entries.flatMap(({ detail }) =>
    [...detail.matchAll(VOLUNTEER_LABEL)].map(([, id]) => Number(id)),
  );
  const hidden = await findHiddenFromStaff(request, [...new Set(ids)]);
  if (hidden.size === 0) {
    return;
  }
  for (const entry of entries) {
    entry.detail = entry.detail.replace(VOLUNTEER_LABEL, (label, id) =>
      hidden.has(Number(id)) ? "A volunteer of another NGO" : label,
    );
  }
}
