import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import { ApiVolunteerCommunicationPatch, UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../config";
import Communication from "../../data/entity/communication.entity";
import {
  dtoCommunication,
  dtoCommunicationEmail,
} from "../../services/dto/dto-communication";
import { idParamSchema } from "../schema";
import { communicationEmailResponseSchema } from "../schema/volunteer-email.schema";
import { assertCommunicationAuthor, isStaffRole } from "../utils";
import { resolveAgentVolunteerAccess } from "../utils/data/agent-volunteer-access";
import { applyRemindOnPatch } from "../utils/data/communication-reminder";
import { lockLiveVolunteer } from "../utils/data/is-volunteer-deactivated";
import { markVolunteerBriefed } from "../utils/data/mark-volunteer-briefed";
import {
  assertVolunteerVisible,
  isVolunteerVisibleToCaller,
} from "../utils/pii/volunteer-visibility";

async function loadEditableCommunication(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
  action: "update" | "delete",
): Promise<Communication> {
  const communication = await fastify.db.communicationRepository.findOne({
    where: { id },
  });
  const notFound = new NotFoundError(`Communication with id:${id} not found.`);
  if (!communication) {
    throw notFound;
  }

  const user = request.authUser!;
  if (isStaffRole(user.role)) {
    if (communication.volunteerId) {
      await assertVolunteerVisible(request, communication.volunteerId);
    }
    assertCommunicationAuthor(communication, user, action);
    return communication;
  }

  if (
    !communication.volunteerId ||
    communication.opportunityId ||
    communication.remindOn ||
    !(await isVolunteerVisibleToCaller(request, communication.volunteerId))
  ) {
    throw notFound;
  }
  const access = await resolveAgentVolunteerAccess(
    request,
    communication.volunteerId,
  );
  if (
    !access.canManageVolunteer ||
    (communication.agentId && communication.agentId !== access.volunteerOwnerId)
  ) {
    throw notFound;
  }
  // canModifyCommunication treats null userId as editable; NGOs may only modify their own entries.
  if (communication.userId !== user.id) {
    throw new UnauthorizedError(
      `You do not have permission to ${action} communication with id:${communication.id}.`,
    );
  }
  assertCommunicationAuthor(communication, user, action);
  return communication;
}

export default async function communicationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  await fastify.addHook("onRequest", fastify.authenticate());
  await fastify.addHook("onRequest", async (request) => {
    const { role } = request.authUser ?? {};
    if (role !== UserRole.AGENT && !isStaffRole(role)) {
      throw new UnauthorizedError("Permission denied");
    }
  });

  fastify.get<{ Params: { id: string } }>(
    "/:id/email",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        params: idParamSchema,
        response: { 200: communicationEmailResponseSchema },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);
      const email = await fastify.db.emailMessageRepository.findOne({
        where: { communicationId: id },
        relations: { communication: true },
      });
      if (!email) {
        throw new NotFoundError(`No email for communication id:${id}.`);
      }
      if (email.communication?.volunteerId) {
        await assertVolunteerVisible(request, email.communication.volunteerId);
      }
      return reply.status(200).send({
        message: `Email of communication id:${id}`,
        data: dtoCommunicationEmail(email),
      });
    },
  );

  fastify.patch<{
    Params: { id: string };
    Body: ApiVolunteerCommunicationPatch;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiCommunicationPatch#" },
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiCommunicationGet#" },
            },
            required: ["message", "data"],
          },
        },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);
      const communication = await loadEditableCommunication(
        fastify,
        request,
        id,
        "update",
      );

      const isStaff = isStaffRole(request.authUser?.role);
      if (!isStaff && request.body.remindOn) {
        throw new UnauthorizedError(
          "Only staff can plan communication reminders.",
        );
      }
      const remindOnPatch = applyRemindOnPatch(communication, request.body);

      const updatedCommunication =
        communication.volunteerId && !isStaff
          ? await fastify.db.communicationRepository.manager.transaction(
              async (manager) => {
                await lockLiveVolunteer(manager, communication.volunteerId!);
                return manager.getRepository(Communication).save({
                  ...communication,
                  ...request.body,
                  ...remindOnPatch,
                });
              },
            )
          : await fastify.db.communicationRepository.save({
              ...communication,
              ...request.body,
              ...remindOnPatch,
            });
      await markVolunteerBriefed(fastify, updatedCommunication);

      return reply.status(200).send({
        message: `Communication with id:${id} updated.`,
        data: dtoCommunication(updatedCommunication),
      });
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
            },
            required: ["message"],
          },
        },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);
      const communication = await loadEditableCommunication(
        fastify,
        request,
        id,
        "delete",
      );

      if (communication.volunteerId && !isStaffRole(request.authUser?.role)) {
        await fastify.db.communicationRepository.manager.transaction(
          async (manager) => {
            await lockLiveVolunteer(manager, communication.volunteerId!);
            await manager.getRepository(Communication).remove(communication);
          },
        );
      } else {
        await fastify.db.communicationRepository.remove(communication);
      }

      return reply.status(200).send({
        message: `Communication with id:${id} deleted.`,
      });
    },
  );
}
