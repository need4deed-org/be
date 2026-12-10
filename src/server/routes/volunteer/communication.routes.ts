import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiVolunteerCommunicationPost } from "need4deed-sdk";
import { dtoCommunication } from "../../../services/dto/dto-communication";
import { idParamSchema } from "../../schema";
import {
  assertCanManageOwnedVolunteer,
  assertCanReadVolunteerSection,
} from "../../utils/data/agent-volunteer-access";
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
      const agentAccess = await assertCanReadVolunteerSection(
        request,
        volunteerId,
      );

      const communications = await fastify.db.communicationRepository.find({
        where: { volunteerId },
        ...(agentAccess ? { relations: { opportunity: true } } : {}),
      });

      let visible = communications;
      if (agentAccess) {
        const activeAgentIds = new Set(agentAccess.activeAgentIds);
        visible = communications.filter((c) => {
          if (c.agentId && !activeAgentIds.has(c.agentId)) {
            return false;
          }
          if (!c.opportunityId) {
            return true;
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
      await assertCanManageOwnedVolunteer(request, volunteerId);
      const { contactType, contactMethod, communicationType, date } =
        request.body;

      const communication = await fastify.db.communicationRepository.save({
        contactType,
        contactMethod,
        communicationType,
        date,
        userId: request.authUser!.id,
        volunteerId,
      });
      await markVolunteerBriefed(fastify, communication);

      return reply.status(201).send({
        message: `Communication created for volunteer_id:${volunteerId}`,
        data: dtoCommunication(communication),
      });
    },
  );
}
