import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiMatchScheduleGet, ApiMatchSchedulePatch } from "need4deed-sdk";
import { idParamSchema } from "../../schema";
import { ParamsId } from "../../types";
import { assertCanAccessMatchHours } from "../../utils/data/assert-can-access-match-hours";
import {
  loadMatchSchedule,
  updateMatchSchedule,
} from "../../utils/data/match-schedule";

export default async function matchScheduleRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.get<{ Params: ParamsId; Reply: ApiMatchScheduleGet }>(
    "/:id/schedule",
    {
      schema: {
        params: idParamSchema,
        response: { 200: { $ref: "ApiMatchScheduleGet#" } },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await assertCanAccessMatchHours(fastify, request, id, "read");
      const manager = fastify.db.opportunityVolunteerRepository.manager;
      return reply.status(200).send(await loadMatchSchedule(manager, id));
    },
  );

  fastify.patch<{
    Params: ParamsId;
    Body: ApiMatchSchedulePatch;
    Reply: ApiMatchScheduleGet;
  }>(
    "/:id/schedule",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiMatchSchedulePatch#" },
        response: { 200: { $ref: "ApiMatchScheduleGet#" } },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await assertCanAccessMatchHours(fastify, request, id, "write");
      const schedule =
        await fastify.db.opportunityVolunteerRepository.manager.transaction(
          async (manager) => {
            await updateMatchSchedule(
              manager,
              id,
              request.body,
              request.authUser?.id,
            );
            return loadMatchSchedule(manager, id);
          },
        );
      return reply.status(200).send(schedule);
    },
  );
}
