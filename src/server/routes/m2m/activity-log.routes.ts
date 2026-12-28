import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import { ApiActivityLogPost, UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../../config";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import {
  dtoActivityLogEntry,
  dtoActivityLogGet,
} from "../../../services/dto/dto-activity-log";
import { idParamSchema } from "../../schema";
import { ParamsId } from "../../types";
import { assertAgentCanManageMatchHours } from "../../utils/data/agent-volunteer-access";
import { assertAgentCanReadOpportunity } from "../../utils/data/assert-agent-owns-opportunity";
import { isStaffRole } from "../../utils/data/is-staff-role";
import { validateActivityLogEntry } from "../../utils/data/validate-activity-log-entry";
import { assertVolunteerVisible } from "../../utils/pii/volunteer-visibility";

async function assertCanAccessMatchLog(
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

export default async function activityLogCollectionRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.get<{ Params: ParamsId }>(
    "/:id/activity-log",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: { $ref: "ApiActivityLogGet#" },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await assertCanAccessMatchLog(fastify, request, id, "read");

      const logs = await fastify.db.activityLogRepository.find({
        where: { opportunityVolunteerId: id },
        order: { date: "ASC" },
      });

      return reply.status(200).send(dtoActivityLogGet(logs));
    },
  );

  fastify.post<{ Params: ParamsId; Body: ApiActivityLogPost }>(
    "/:id/activity-log",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiActivityLogPost#" },
        response: {
          201: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiActivityLogEntry#" },
            },
            required: ["message", "data"],
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await assertCanAccessMatchLog(fastify, request, id, "write");
      validateActivityLogEntry(request.body);

      const log = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          date: request.body.date,
          hours: request.body.hours,
          opportunityVolunteerId: id,
        }),
      );

      return reply.status(201).send({
        message: `Activity log entry created for OpportunityVolunteer id:${id}`,
        data: dtoActivityLogEntry(log),
      });
    },
  );
}
