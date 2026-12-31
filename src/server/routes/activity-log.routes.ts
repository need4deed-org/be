import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ActivityLogSource,
  ApiActivityLogPatch,
  UserRole,
} from "need4deed-sdk";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import { dtoActivityLogEntry } from "../../services/dto/dto-activity-log";
import { idParamSchema } from "../schema";
import { ParamsId } from "../types";
import { assertAgentCanManageMatchHours } from "../utils/data/agent-volunteer-access";
import {
  assertDateNotCounted,
  assertNoManualEntry,
  assertWithinMatchDates,
  lockMatch,
} from "../utils/data/assert-date-not-counted";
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
  await assertAgentCanManageMatchHours(
    request,
    log.opportunityVolunteer,
    notFound,
  );
  return log;
}

function activityLogChanges(
  log: ActivityLog,
  body: ApiActivityLogPatch,
): Partial<ActivityLog> {
  const isCounted = log.source === ActivityLogSource.SCHEDULE;
  if ("skipped" in body && body.skipped !== undefined) {
    if (!isCounted) {
      throw new BadRequestError(
        "Only hours counted from the schedule can be skipped; delete a manual entry instead.",
      );
    }
    return {
      skippedAt: body.skipped ? (log.skippedAt ?? new Date()) : null,
    };
  }
  const { hours } = body;
  const date =
    body.date !== undefined &&
    String(body.date).slice(0, 10) !== String(log.date).slice(0, 10)
      ? body.date
      : undefined;
  if (isCounted && date !== undefined) {
    throw new BadRequestError(
      "The date of hours counted from the schedule can't change; skip it instead.",
    );
  }
  validateActivityLogEntry(body);
  return {
    ...(date !== undefined ? { date } : {}),
    ...(hours !== undefined ? { hours } : {}),
  };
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

      const updatedById = request.authUser?.id ?? null;
      const updated =
        await fastify.db.activityLogRepository.manager.transaction(
          async (manager) => {
            await lockMatch(manager, log.opportunityVolunteerId);
            const current = await manager.findOne(ActivityLog, {
              where: { id },
            });
            if (!current) {
              throw new NotFoundError(`Activity log entry id:${id} not found`);
            }
            const changes = activityLogChanges(current, request.body);
            if (changes.date !== undefined) {
              await assertDateNotCounted(
                manager,
                current.opportunityVolunteerId,
                changes.date,
              );
            }
            if (changes.skippedAt === null && current.skippedAt) {
              await assertWithinMatchDates(
                manager,
                current.opportunityVolunteerId,
                current.date,
              );
              await assertNoManualEntry(
                manager,
                current.opportunityVolunteerId,
                current.date,
              );
            }
            await manager.update(ActivityLog, id, { ...changes, updatedById });
            return manager.findOneByOrFail(ActivityLog, { id });
          },
        );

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
      if (log.source === ActivityLogSource.SCHEDULE) {
        throw new BadRequestError(
          "Hours counted from the schedule can't be deleted; skip them instead.",
        );
      }

      await fastify.db.activityLogRepository.remove(log);

      return reply.status(200).send({
        message: `Activity log entry id:${id} deleted`,
      });
    },
  );
}
