import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiActivityLogPatch, UserRole } from "need4deed-sdk";
import { NotFoundError } from "../../config";
import { dtoActivityLogEntry } from "../../services/dto/dto-activity-log";
import { idParamSchema } from "../schema";
import { ParamsId } from "../types";
import { validateActivityLogEntry } from "../utils/data/validate-activity-log-entry";
import { assertVolunteerVisible } from "../utils/pii/volunteer-visibility";

export default async function activityLogRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.patch<{ Params: ParamsId; Body: ApiActivityLogPatch }>(
    "/:id",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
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

      const log = await fastify.db.activityLogRepository.findOne({
        where: { id },
        relations: { opportunityVolunteer: true },
      });
      if (!log) {
        throw new NotFoundError(`Activity log entry id:${id} not found`);
      }
      await assertVolunteerVisible(
        request,
        log.opportunityVolunteer.volunteerId,
      );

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
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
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

      const log = await fastify.db.activityLogRepository.findOne({
        where: { id },
        relations: { opportunityVolunteer: true },
      });
      if (!log) {
        throw new NotFoundError(`Activity log entry id:${id} not found`);
      }
      await assertVolunteerVisible(
        request,
        log.opportunityVolunteer.volunteerId,
      );

      await fastify.db.activityLogRepository.remove(log);

      return reply.status(200).send({
        message: `Activity log entry id:${id} deleted`,
      });
    },
  );
}
