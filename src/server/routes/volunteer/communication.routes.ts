import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  AgentMembershipStatus,
  ApiVolunteerCommunicationPost,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { NotFoundError } from "../../../config";
import Communication from "../../../data/entity/communication.entity";
import { dtoCommunication } from "../../../services/dto/dto-communication";
import { idParamSchema } from "../../schema";
import {
  assertCanManageOwnedVolunteer,
  assertCanReadVolunteerSection,
} from "../../utils/data/agent-volunteer-access";
import { isStaffRole } from "../../utils/data/is-staff-role";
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
      const agentAccess = await assertCanReadVolunteerSection(
        request,
        volunteerId,
      );

      if (
        !agentAccess &&
        isStaffRole(request.authUser?.role) &&
        !(await fastify.db.volunteerRepository.existsBy({ id: volunteerId }))
      ) {
        throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
      }

      const filterUnlinkedByAuthor = Boolean(
        agentAccess && !agentAccess.ownsVolunteer,
      );
      const [communications, callerAgentMembers] = await Promise.all([
        fastify.db.communicationRepository.find({
          where: { volunteerId },
          ...(agentAccess
            ? {
                relations: {
                  opportunity: true,
                  ...(filterUnlinkedByAuthor ? { user: true } : {}),
                },
              }
            : {}),
        }),
        filterUnlinkedByAuthor && agentAccess!.activeAgentIds.length
          ? fastify.db.agentPersonRepository.find({
              select: { personId: true },
              where: {
                agentId: In(agentAccess!.activeAgentIds),
                status: AgentMembershipStatus.ACTIVE,
              },
            })
          : [],
      ]);

      let visible = communications;
      if (agentAccess) {
        const activeAgentIds = new Set(agentAccess.activeAgentIds);
        const callerAgentPersonIds = new Set(
          callerAgentMembers.map(({ personId }) => personId),
        );
        visible = communications.filter((c) => {
          if (c.agentId && !activeAgentIds.has(c.agentId)) {
            return false;
          }
          if (!c.opportunityId) {
            if (agentAccess.ownsVolunteer) {
              return true;
            }
            if (c.userId === request.authUser?.id) {
              return true;
            }
            return Boolean(
              c.user?.role === UserRole.AGENT &&
                c.user.personId &&
                callerAgentPersonIds.has(c.user.personId),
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
      await assertCanManageOwnedVolunteer(request, volunteerId);
      const { contactType, contactMethod, communicationType, date } =
        request.body;

      const communication =
        await fastify.db.communicationRepository.manager.transaction(
          async (manager) => {
            await lockLiveVolunteer(manager, volunteerId);
            return manager.getRepository(Communication).save({
              contactType,
              contactMethod,
              communicationType,
              date,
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
