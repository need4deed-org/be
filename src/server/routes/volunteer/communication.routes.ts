import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiVolunteerCommunicationPost } from "need4deed-sdk";
import { In, IsNull } from "typeorm";
import { UnauthorizedError } from "../../../config";
import Communication from "../../../data/entity/communication.entity";
import { dtoCommunication } from "../../../services/dto/dto-communication";
import { idParamSchema } from "../../schema";
import { isStaffRole } from "../../utils";
import {
  assertCanManageOwnedVolunteer,
  assertCanReadVolunteerSection,
} from "../../utils/data/agent-volunteer-access";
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
      config: { allowPastMatchVisibility: true },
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
      const agentAccess = await assertCanReadVolunteerSection(
        request,
        volunteerId,
      );
      const isStaff = isStaffRole(request.authUser?.role);

      const communications = await fastify.db.communicationRepository.find({
        where: { volunteerId, ...(!isStaff ? { remindOn: IsNull() } : {}) },
        ...(agentAccess ? { relations: { opportunity: true } } : {}),
      });
      if (isStaff && communications.length > 0) {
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
      if (!isStaff) {
        communications.forEach((communication) => {
          communication.note = null;
        });
      }

      let visible = communications;
      if (agentAccess) {
        const activeAgentIds = new Set(agentAccess.activeAgentIds);
        visible = communications.filter((c) => {
          if (c.agentId && !activeAgentIds.has(c.agentId)) {
            return false;
          }
          if (!c.opportunityId) {
            return (
              agentAccess.ownsVolunteer ||
              Boolean(c.agentId && activeAgentIds.has(c.agentId))
            );
          }
          return agentAccess.ownsVolunteer
            ? Boolean(
                c.opportunity?.agentId &&
                  activeAgentIds.has(c.opportunity.agentId),
              )
            : agentAccess.matchedOpportunityIds.includes(c.opportunityId);
        });
      }

      return reply.status(200).send({
        message: `List of communications for volunteer_id:${volunteerId}`,
        data: visible.map(dtoCommunication),
      });
    },
  );

  fastify.post<{ Params: { id: number }; Body: ApiVolunteerCommunicationPost }>(
    "/",
    {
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
      const ownerAgentId = await assertCanManageOwnedVolunteer(
        request,
        volunteerId,
      );
      const { contactType, contactMethod, communicationType, date, remindOn } =
        request.body;
      if (remindOn && !isStaffRole(request.authUser?.role)) {
        throw new UnauthorizedError(
          "Only staff can plan communication reminders.",
        );
      }
      assertRemindOnNotPast(remindOn);

      const communication =
        await fastify.db.communicationRepository.manager.transaction(
          async (manager) => {
            await lockLiveVolunteer(manager, volunteerId);
            return manager.getRepository(Communication).save({
              contactType,
              contactMethod,
              communicationType,
              date,
              ...(remindOn !== undefined ? { remindOn } : {}),
              ...(ownerAgentId !== null ? { agentId: ownerAgentId } : {}),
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
