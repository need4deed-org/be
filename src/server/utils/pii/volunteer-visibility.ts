import { FastifyRequest } from "fastify";
import { UserRole } from "need4deed-sdk";
import { NotFoundError } from "../../../config";
import { isStaffRole } from "../data/is-staff-role";
import { getSharingPeerAgentIds } from "../data/live-sharing-agents";
import { getNeed4deedAgentId } from "../data/need4deed-agent";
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

export function isVolunteerVisible(
  volunteer: VolunteerOwnership,
  visibility: CallerVisibility | null,
): boolean {
  if (!visibility || volunteer.ownerAgentId === null) {
    return true;
  }
  return (
    visibility.ownerAgentIds.has(volunteer.ownerAgentId) ||
    (volunteer.personId !== null &&
      visibility.personIds.has(volunteer.personId))
  );
}

export async function assertVolunteerVisible(
  request: FastifyRequest,
  volunteerId: number,
): Promise<void> {
  const visibility = await resolveVolunteerVisibility(request);
  if (!visibility) {
    return;
  }
  const volunteer = await request.server.db.volunteerRepository.findOne({
    select: { id: true, ownerAgentId: true, personId: true },
    where: { id: volunteerId },
  });
  if (!volunteer || !isVolunteerVisible(volunteer, visibility)) {
    throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
  }
}
