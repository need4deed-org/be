import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { In } from "typeorm";
import { dtoVolunteerAuditLog } from "../../../services/dto/dto-volunteer-audit-log";
import { idParamSchema, volunteerAuditLogSchemaGet200 } from "../../schema";
import { assertCanReadVolunteerSection } from "../../utils/data/agent-volunteer-access";

const AGENT_ID_IN_DETAIL = /\(id:(\d+)\)/;
const QUOTED_OPPORTUNITY_TITLE = /opportunity "(.+)"/i;

export default function volunteerAuditLogRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Params: { id: number } }>(
    "/",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: volunteerAuditLogSchemaGet200,
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id;
      const agentAccess = await assertCanReadVolunteerSection(request, id);

      const entries = await fastify.db.volunteerAuditLogRepository.find({
        where: { volunteerId: id },
        order: { occurredAt: "DESC", id: "DESC" },
      });

      let visible = entries;
      if (agentAccess) {
        const activeAgentIds = new Set(agentAccess.activeAgentIds);
        const hasOpportunityEntries = entries.some(
          (entry) => entry.type === "opportunity_status_changed",
        );
        const callerOpportunities =
          hasOpportunityEntries && agentAccess.activeAgentIds.length
            ? await fastify.db.opportunityRepository.find({
                select: { id: true, title: true },
                where: { agentId: In(agentAccess.activeAgentIds) },
              })
            : [];
        const allowedOpportunityLabels = new Set(
          callerOpportunities.flatMap((o) => [o.title, `#${o.id}`]),
        );

        visible = entries.filter((entry) => {
          if (entry.type === "owner_changed") {
            return agentAccess.ownsVolunteer;
          }
          if (
            entry.type === "agent_linked" ||
            entry.type === "agent_unlinked"
          ) {
            const match = AGENT_ID_IN_DETAIL.exec(entry.detail);
            return Boolean(match && activeAgentIds.has(Number(match[1])));
          }
          if (entry.type === "opportunity_status_changed") {
            const match = QUOTED_OPPORTUNITY_TITLE.exec(entry.detail);
            return Boolean(match && allowedOpportunityLabels.has(match[1]));
          }
          return true;
        });
      }

      return reply.send({
        message: `Activity log for volunteer ${id}`,
        data: visible.map(dtoVolunteerAuditLog),
      });
    },
  );
}
