import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import { ApiActivityLogPatch, UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../config";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import { dtoActivityLogEntry } from "../../services/dto/dto-activity-log";
import { idParamSchema } from "../schema";
import { ParamsId } from "../types";
import { isInactive } from "../utils/data/assert-agent-can-create-match";
import { agentOwnsOpportunity } from "../utils/data/assert-agent-owns-opportunity";
import { isStaffRole } from "../utils/data/is-staff-role";
import { validateActivityLogEntry } from "../utils/data/validate-activity-log-entry";
import { assertVolunteerVisible } from "../utils/pii/volunteer-visibility";

async function loadAccessibleActivityLog(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
): Promise<ActivityLog> {
  const role = request.authUser?.role;
  const isStaff = isStaffRole(role);
  if (!isStaff && role !== UserRole.AGENT) {
    throw new UnauthorizedError();
  }
  const notFound = new NotFoundError(`Activity log entry id:${id} not found`);
  const log = await fastify.db.activityLogRepository.findOne({
    where: { id },
    relations: isStaff
      ? { opportunityVolunteer: true }
      : { opportunityVolunteer: { opportunity: { agent: true } } },
  });
  if (!log) {
    throw notFound;
  }
  if (isStaff) {
    await assertVolunteerVisible(request, log.opportunityVolunteer.volunteerId);
    return log;
  }
  if (
    !(await agentOwnsOpportunity(
      request,
      log.opportunityVolunteer.opportunity?.agentId,
    ))
  ) {
    throw notFound;
  }
  if (isInactive(log.opportunityVolunteer.opportunity?.agent)) {
    throw new UnauthorizedError("This NGO is inactive.");
  }
  return log;
}

export default async function activityLogRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.patch<{ Params: ParamsId; Body: ApiActivityLogPatch }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiActivityLogPatch#" },
        response: {
          200: {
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
      const log = await loadAccessibleActivityLog(fastify, request, id);

      const { date, hours } = request.body;
      validateActivityLogEntry(request.body);
      const updated = await fastify.db.activityLogRepository.save({
        ...log,
        ...(date !== undefined ? { date } : {}),
        ...(hours !== undefined ? { hours } : {}),
      });

      return reply.status(200).send({
        message: `Activity log entry id:${id} updated`,
        data: dtoActivityLogEntry(updated),
      });
    },
  );

  fastify.delete<{ Params: ParamsId }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: {
            type: "object",
            properties: { message: { type: "string" } },
            required: ["message"],
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const log = await loadAccessibleActivityLog(fastify, request, id);

      await fastify.db.activityLogRepository.remove(log);

      return reply.status(200).send({
        message: `Activity log entry id:${id} deleted`,
      });
    },
  );
}
