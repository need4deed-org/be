import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import { ApiVolunteerCommunicationPatch, UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../config";
import Communication from "../../data/entity/communication.entity";
import { dtoCommunication } from "../../services/dto/dto-communication";
import { idParamSchema } from "../schema";
import { assertCommunicationAuthor, isStaffRole } from "../utils";
import { assertCanManageOwnedVolunteer } from "../utils/data/agent-volunteer-access";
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
    communication.volunteerId &&
    !(await isVolunteerVisibleToCaller(request, communication.volunteerId))
  ) {
    throw notFound;
  }
  if (!communication.volunteerId) {
    throw new UnauthorizedError("Permission denied");
  }
  if (communication.agentId || communication.opportunityId) {
    throw notFound;
  }
  await assertCanManageOwnedVolunteer(request, communication.volunteerId);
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

      const updatedCommunication =
        await fastify.db.communicationRepository.save({
          ...communication,
          ...request.body,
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

      await fastify.db.communicationRepository.remove(communication);

      return reply.status(200).send({
        message: `Communication with id:${id} deleted.`,
      });
    },
  );
}
