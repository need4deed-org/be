import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiVolunteerCommunicationPost, UserRole } from "need4deed-sdk";
import { In, IsNull } from "typeorm";
import { UnauthorizedError } from "../../../config";
import Communication from "../../../data/entity/communication.entity";
import { dtoCommunication } from "../../../services/dto/dto-communication";
import { idParamSchema } from "../../schema";
import { isStaffRole } from "../../utils";
import { assertRemindOnNotPast } from "../../utils/data/communication-reminder";
import { lockLiveVolunteer } from "../../utils/data/is-volunteer-deactivated";
import { markVolunteerBriefed } from "../../utils/data/mark-volunteer-briefed";

export default function volunteerCommunicationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Params: { id: string } }>(
    "/",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { type: "array", items: { $ref: "ApiCommunicationGet#" } },
            },
            required: ["message", "data"],
          },
        },
      },
    },
    async (request, reply) => {
      const volunteerId = Number(request.params.id);
      const volunteerRepository = fastify.db.volunteerRepository;
      const id = volunteerId;
      const volunteer = await volunteerRepository.findOneByOrFail({
        id,
      });

      const role = request.authUser?.role;
      const isSelf =
        role === UserRole.VOLUNTEER &&
        request.authUser?.personId !== undefined &&
        request.authUser?.personId !== null &&
        request.authUser.personId === volunteer.personId;
      if (!isStaffRole(role) && !isSelf) {
        throw new UnauthorizedError();
      }

      const communications = await fastify.db.communicationRepository.find({
        where: { volunteerId, ...(isSelf ? { remindOn: IsNull() } : {}) },
      });
      if (!isSelf && communications.length > 0) {
        const emails = await fastify.db.emailMessageRepository.find({
          select: { communicationId: true, subject: true, direction: true },
          where: { communicationId: In(communications.map(({ id }) => id)) },
        });
        const byCommunication = new Map(
          emails.map((email) => [email.communicationId, email]),
        );
        communications.forEach((communication) => {
          communication.email = byCommunication.get(communication.id);
        });
      }

      return reply.status(200).send({
        message: `List of communications for volunteer_id:${volunteerId}`,
        data: communications.map(dtoCommunication),
      });
    },
  );

  fastify.post<{ Params: { id: number }; Body: ApiVolunteerCommunicationPost }>(
    "/",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiCommunicationPost#" },
        response: {
          201: {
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
      const volunteerId = Number(request.params.id);
      assertRemindOnNotPast(request.body.remindOn);
      const communication =
        await fastify.db.communicationRepository.manager.transaction(
          async (manager) => {
            await lockLiveVolunteer(manager, volunteerId);
            return manager.getRepository(Communication).save({
              ...request.body,
              userId: request.authUser!.id,
              volunteerId,
            });
          },
        );
      await markVolunteerBriefed(fastify, communication);

      return reply.status(201).send({
        message: `Communication created for volunteer_id:${volunteerId}`,
        data: dtoCommunication(communication),
      });
    },
  );
}
