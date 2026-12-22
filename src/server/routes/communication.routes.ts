import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiVolunteerCommunicationPatch, UserRole } from "need4deed-sdk";
import { NotFoundError } from "../../config";
import {
  dtoCommunication,
  dtoCommunicationEmail,
} from "../../services/dto/dto-communication";
import { idParamSchema } from "../schema";
import { communicationEmailResponseSchema } from "../schema/volunteer-email.schema";
import { assertCommunicationAuthor } from "../utils";
import { applyRemindOnPatch } from "../utils/data/communication-reminder";
import { markVolunteerBriefed } from "../utils/data/mark-volunteer-briefed";
import { assertVolunteerVisible } from "../utils/pii/volunteer-visibility";

export default async function communicationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  await fastify.addHook(
    "onRequest",
    fastify.authenticate({ role: UserRole.COORDINATOR }),
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/email",
    {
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

      const communicationRepository = fastify.db.communicationRepository;
      const communication = await communicationRepository.findOne({
        where: { id },
      });
      if (communication?.volunteerId) {
        await assertVolunteerVisible(request, communication.volunteerId);
      }

      if (!communication) {
        throw new NotFoundError(`Communication with id:${id} not found.`);
      }

      assertCommunicationAuthor(communication, request.authUser!, "update");

      const updatedCommunication = await communicationRepository.save({
        ...communication,
        ...request.body,
        ...applyRemindOnPatch(communication, request.body),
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

      const communicationRepository = fastify.db.communicationRepository;
      const communication = await communicationRepository.findOne({
        where: { id },
      });
      if (communication?.volunteerId) {
        await assertVolunteerVisible(request, communication.volunteerId);
      }

      if (!communication) {
        throw new NotFoundError(`Communication with id:${id} not found.`);
      }

      assertCommunicationAuthor(communication, request.authUser!, "delete");

      await communicationRepository.remove(communication);

      return reply.status(200).send({
        message: `Communication with id:${id} deleted.`,
      });
    },
  );
}
