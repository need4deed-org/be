import { FastifyInstance, FastifyRequest } from "fastify";
import { UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../../config";
import { assertVolunteerVisible } from "../pii/volunteer-visibility";
import { assertAgentCanManageMatchHours } from "./agent-volunteer-access";
import { assertAgentCanReadOpportunity } from "./assert-agent-owns-opportunity";
import { isStaffRole } from "./is-staff-role";

export async function assertCanAccessMatchHours(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
  access: "read" | "write",
): Promise<void> {
  const { role, personId } = request.authUser ?? {};
  const isStaff = isStaffRole(role);
  const ov = await fastify.db.opportunityVolunteerRepository.findOne({
    where: { id },
    ...(isStaff
      ? {}
      : {
          relations: { opportunity: { agent: true }, volunteer: true },
          select: {
            id: true,
            status: true,
            opportunityId: true,
            opportunity: {
              id: true,
              agentId: true,
              agent: { id: true, engagementStatus: true },
            },
            volunteer: { id: true, personId: true },
          },
        }),
  });
  const notFound = new NotFoundError(`OpportunityVolunteer id:${id} not found`);
  if (!ov) {
    throw notFound;
  }
  if (isStaff) {
    await assertVolunteerVisible(request, ov.volunteerId);
    return;
  }
  if (role === UserRole.AGENT) {
    if (access === "read") {
      await assertAgentCanReadOpportunity(
        request,
        ov.opportunityId,
        ov.opportunity?.agentId,
      );
    } else {
      await assertAgentCanManageMatchHours(request, ov, notFound);
    }
    return;
  }
  if (role === UserRole.VOLUNTEER && access === "read") {
    if (!personId || ov.volunteer?.personId !== personId) {
      throw notFound;
    }
    return;
  }
  throw new UnauthorizedError();
}
