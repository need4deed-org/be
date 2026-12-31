import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ActivityLogSource, ApiActivityLogPost } from "need4deed-sdk";
import { IsNull } from "typeorm";
import { ConflictError } from "../../../config";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import {
  dtoActivityLogEntry,
  dtoActivityLogGet,
} from "../../../services/dto/dto-activity-log";
import { idParamSchema } from "../../schema";
import { ParamsId } from "../../types";
import { assertCanAccessMatchHours } from "../../utils/data/assert-can-access-match-hours";
import { validateActivityLogEntry } from "../../utils/data/validate-activity-log-entry";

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
      await assertCanAccessMatchHours(fastify, request, id, "read");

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
      await assertCanAccessMatchHours(fastify, request, id, "write");
      validateActivityLogEntry(request.body);

      const counted = await fastify.db.activityLogRepository.exists({
        where: {
          opportunityVolunteerId: id,
          date: request.body.date,
          source: ActivityLogSource.SCHEDULE,
          skippedAt: IsNull(),
        },
      });
      if (counted) {
        throw new ConflictError(
          "Hours for this date are already counted from the schedule; edit that entry instead.",
        );
      }

      const log = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          date: request.body.date,
          hours: request.body.hours,
          opportunityVolunteerId: id,
          source: ActivityLogSource.MANUAL,
          createdById: request.authUser?.id ?? null,
          updatedById: request.authUser?.id ?? null,
        }),
      );

      return reply.status(201).send({
        message: `Activity log entry created for OpportunityVolunteer id:${id}`,
        data: dtoActivityLogEntry(log),
      });
    },
  );
}
