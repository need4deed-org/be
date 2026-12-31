import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ActivityLogSource, ApiActivityLogPost, UserRole } from "need4deed-sdk";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import {
  dtoActivityLogEntry,
  dtoActivityLogGet,
} from "../../../services/dto/dto-activity-log";
import { idParamSchema } from "../../schema";
import { ParamsId } from "../../types";
import { assertCanAccessMatchHours } from "../../utils/data/assert-can-access-match-hours";
import { assertDateNotCounted } from "../../utils/data/assert-date-not-counted";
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

      const body = dtoActivityLogGet(logs);
      if (request.authUser?.role === UserRole.VOLUNTEER) {
        body.data = body.data.map((entry) => ({
          ...entry,
          createdByUserId: null,
          updatedByUserId: null,
        }));
      }
      return reply.status(200).send(body);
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

      const log = await fastify.db.activityLogRepository.manager.transaction(
        async (manager) => {
          await assertDateNotCounted(manager, id, request.body.date);
          return manager.save(
            new ActivityLog({
              date: request.body.date,
              hours: request.body.hours,
              opportunityVolunteerId: id,
              source: ActivityLogSource.MANUAL,
              createdById: request.authUser?.id ?? null,
              updatedById: request.authUser?.id ?? null,
            }),
          );
        },
      );

      return reply.status(201).send({
        message: `Activity log entry created for OpportunityVolunteer id:${id}`,
        data: dtoActivityLogEntry(log),
      });
    },
  );
}
