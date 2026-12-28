import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { In } from "typeorm";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import { dtoVolunteerAuditLog } from "../../../services/dto/dto-volunteer-audit-log";
import { idParamSchema, volunteerAuditLogSchemaGet200 } from "../../schema";
import { assertCanReadVolunteerSection } from "../../utils/data/agent-volunteer-access";

const AGENT_ID_IN_DETAIL = /\(id:(\d+)\)[^(]*$/;

function resolveEntryOpportunityId(entry: VolunteerAuditLog): number | null {
  if (typeof entry.opportunityId === "number") {
    return entry.opportunityId;
  }
  const matchOpportunityId = entry.match?.opportunityId;
  return typeof matchOpportunityId === "number" &&
    Number.isInteger(matchOpportunityId)
    ? matchOpportunityId
    : null;
}

export default function volunteerAuditLogRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Params: { id: number } }>(
    "/",
    {
      config: { allowPastMatchVisibility: true },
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
        const entryOpportunityIds = [
          ...new Set(
            entries
              .filter((entry) => entry.type === "opportunity_status_changed")
              .map(resolveEntryOpportunityId)
              .filter((oppId): oppId is number => oppId !== null),
          ),
        ];
        const opportunityAgentById = entryOpportunityIds.length
          ? new Map(
              (
                await fastify.db.opportunityRepository.find({
                  select: { id: true, agentId: true },
                  where: { id: In(entryOpportunityIds) },
                })
              ).map(({ id: opportunityId, agentId }) => [
                opportunityId,
                agentId,
              ]),
            )
          : new Map<number, number | null>();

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
            const opportunityId = resolveEntryOpportunityId(entry);
            if (
              opportunityId !== null &&
              opportunityAgentById.has(opportunityId)
            ) {
              const opportunityAgentId =
                opportunityAgentById.get(opportunityId);
              return (
                typeof opportunityAgentId === "number" &&
                activeAgentIds.has(opportunityAgentId)
              );
            }
            return agentAccess.ownsVolunteer;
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
