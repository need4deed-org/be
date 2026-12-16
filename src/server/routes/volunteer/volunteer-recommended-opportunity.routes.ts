import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiRecommendedMatchesQuery,
  ApiRecommendedOpportunity,
  OpportunityStatusType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { FindOptionsWhere, In, Raw } from "typeorm";
import { NotFoundError, UnauthorizedError } from "../../../config";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import {
  idParamSchema,
  recommendedOpportunitiesQuerySchema,
  responseSchema,
} from "../../schema";
import { ParamsId, ReplyData } from "../../types";
import {
  andIntoWhere,
  commuteOf,
  getGroupAgentIdsForAgent,
  isStaffRole,
  loadCommuteRangesForCaller,
  resolveGroupCoordinatorScope,
} from "../../utils";
import { resolveAgentVolunteerAccess } from "../../utils/data/agent-volunteer-access";
import { closedForVolunteersIdWhere } from "../../utils/data/no-match-found";
import {
  dtoOpportunityListForCaller,
  loadOpportunityList,
} from "../../utils/data/opportunity-list";
import {
  isGermanOpportunity,
  matchScore,
  recommendationOpportunityRelations,
  recommendationVolunteerRelations,
  speaksFluentGerman,
  topRanked,
} from "../../utils/data/recommended-matches";
import { requestLanguage } from "../../utils/data/request-language";

export default function volunteerRecommendedOpportunityRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Params: ParamsId;
    Querystring: Required<ApiRecommendedMatchesQuery> & { language?: string };
    Reply: ReplyData<ApiRecommendedOpportunity[]>;
  }>(
    "/",
    {
      config: { allowPastMatchVisibility: true },
      schema: {
        params: idParamSchema,
        querystring: recommendedOpportunitiesQuerySchema,
        response: responseSchema("ApiRecommendedOpportunity#", true, false),
      },
    },
    async (request, reply) => {
      const role = request.authUser?.role;
      const isStaff = isStaffRole(role);
      if (!isStaff && role !== UserRole.AGENT) {
        throw new UnauthorizedError("Permission denied");
      }
      const { id } = request.params;

      const [groupScope, volunteer] = await Promise.all([
        isStaff ? null : resolveGroupCoordinatorScope(request),
        fastify.db.volunteerRepository.findOne({
          where: { id },
          relations: recommendationVolunteerRelations,
          relationLoadStrategy: "query",
        }),
      ]);
      if (!volunteer) {
        throw new NotFoundError(`Volunteer (id:${id}) not found.`);
      }

      let allowedOpportunityAgentIds: number[] | null = null;
      if (!isStaff) {
        const access = await resolveAgentVolunteerAccess(
          request,
          id,
          volunteer,
        );
        const activeAgentIdSet = new Set(access.activeAgentIds);
        const volunteerGroupAgentIds =
          groupScope !== null
            ? getGroupAgentIdsForAgent(groupScope, volunteer.ownerAgentId)
            : null;
        const ownerInGroupAndActive =
          volunteerGroupAgentIds !== null &&
          volunteer.ownerAgentId !== null &&
          activeAgentIdSet.has(volunteer.ownerAgentId);
        if (ownerInGroupAndActive) {
          const groupMemberAgentIds = new Set(groupScope!.groupAgentIds);
          const outsideDirectAgentIds = access.ownsDirectly
            ? access.directAgentIds.filter(
                (agentId) => !groupMemberAgentIds.has(agentId),
              )
            : [];
          allowedOpportunityAgentIds = [
            ...new Set([
              ...volunteerGroupAgentIds.filter((agentId) =>
                activeAgentIdSet.has(agentId),
              ),
              ...outsideDirectAgentIds,
              ...access.matchedOpportunityAgentIds.filter((agentId) =>
                activeAgentIdSet.has(agentId),
              ),
            ]),
          ];
        } else if (access.ownsVolunteer || access.isMatched) {
          if (access.ownsDirectly) {
            allowedOpportunityAgentIds = [
              ...new Set([
                ...access.directAgentIds,
                ...access.matchedOpportunityAgentIds.filter((agentId) =>
                  activeAgentIdSet.has(agentId),
                ),
              ]),
            ];
          } else if (groupScope !== null) {
            const scoped = new Set<number>();
            for (const matchedAgentId of access.matchedOpportunityAgentIds) {
              const matchedGroup = getGroupAgentIdsForAgent(
                groupScope,
                matchedAgentId,
              );
              if (matchedGroup) {
                matchedGroup
                  .filter((agentId) => activeAgentIdSet.has(agentId))
                  .forEach((agentId) => scoped.add(agentId));
              } else {
                scoped.add(matchedAgentId);
              }
            }
            allowedOpportunityAgentIds = [...scoped];
          } else {
            allowedOpportunityAgentIds = access.directAgentIds;
          }
        } else if (volunteerGroupAgentIds !== null) {
          throw new UnauthorizedError("This NGO is inactive.");
        } else {
          throw new UnauthorizedError("Permission denied");
        }
      }
      const message = `Recommended opportunities for volunteer (id:${id}).`;
      if (
        volunteer.statusEngagement !== VolunteerStateEngagementType.AVAILABLE ||
        (allowedOpportunityAgentIds !== null &&
          allowedOpportunityAgentIds.length === 0)
      ) {
        return reply.status(200).send({ message, data: [] });
      }

      const types = volunteer.statusTypes ?? [];
      const where: FindOptionsWhere<Opportunity> = {
        status: OpportunityStatusType.SEARCHING,
        type: In(types),
        ...(allowedOpportunityAgentIds !== null
          ? { agentId: In(allowedOpportunityAgentIds) }
          : {}),
        id: Raw(
          (column) =>
            `${column} NOT IN (SELECT opportunity_id FROM opportunity_volunteer WHERE volunteer_id = :volunteerId)`,
          { volunteerId: id },
        ),
      };
      andIntoWhere(where, "id", closedForVolunteersIdWhere());

      const fluentGerman = speaksFluentGerman(volunteer);
      const candidates = types.length
        ? (
            await fastify.db.opportunityRepository.find({
              where,
              relations: recommendationOpportunityRelations,
              relationLoadStrategy: "query",
            })
          ).filter(
            (opportunity) => fluentGerman || !isGermanOpportunity(opportunity),
          )
        : [];

      const recommended = await loadOpportunityList(
        fastify,
        topRanked(
          candidates,
          (opportunity) => matchScore(opportunity, volunteer),
          request.query.limit,
        ).map(({ id: opportunityId }) => opportunityId),
      );

      const data = await dtoOpportunityListForCaller(
        fastify,
        request,
        recommended,
        requestLanguage(request.query),
      );

      const commutes = await loadCommuteRangesForCaller(
        request,
        recommended.map(({ id: opportunityId, agentId }) => ({
          volunteerId: id,
          opportunityId,
          opportunityAgentId: agentId,
        })),
      );

      return reply.status(200).send({
        message,
        data: data.map((opportunity) => ({
          ...opportunity,
          commute: commuteOf(commutes, {
            volunteerId: id,
            opportunityId: Number(opportunity.id),
          }),
        })),
      });
    },
  );
}
