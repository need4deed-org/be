import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiOpportunityVolunteerGet,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config/error/fastify";
import {
  updateOpportunityMatching,
  updateVolunteerMatching,
} from "../../../data/utils";
import { volunteerOpportunityVolunteerDTO } from "../../../services";
import {
  idmM2mIdParamSchema,
  idParamSchema,
  opportunityVolunteerPatchSchema,
  responseErrors,
  responseSchema,
} from "../../schema";
import {
  AGENT_MATCH_STATUSES,
  AGENT_REMOVABLE_STATUSES,
  AGENT_SETTABLE_STATUSES,
  areAgentsInSameGroup,
  assertCoordinatorOrGroupCoordinator,
  commuteFor,
  isAgentInGroup,
  isInactive,
  loadCommuteRangesForCaller,
} from "../../utils";
import {
  getCallerOrganizationScope,
  getCallerReadableAgentIds,
} from "../../utils/data/get-caller-organization-scope";
import { resolveGroupCoordinatorScope } from "../../utils/data/group-scope";
import { requestLanguage } from "../../utils/data/request-language";
import { deleteMatch } from "../../utils/data/sync-volunteer-engagement";
import { translateOpportunities } from "../../utils/data/translate-opportunities";
import { maskForCaller } from "../../utils/pii/pre-serialization";
import { resolveVolunteerVisibility } from "../../utils/pii/volunteer-visibility";

const msg400 = "URL param must ba a positive number";

const msg404 = (m2mId: number, volunteerId: number) =>
  `There's no M2M relation id:${m2mId} for volunteer id:${volunteerId} to an opportunity`;

const msg200 = (
  opportunityId: number,
  volunteerId: number,
  action: "updated" | "deleted",
) =>
  `Relation for volunteer id:${volunteerId} and opportunity id:${opportunityId} has been ${action}.`;

export default function volunteerOpportunityVolunteerRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Params: { id: number };
    Reply: { message: string; data: ApiOpportunityVolunteerGet[] };
  }>(
    "/",
    {
      schema: {
        params: idParamSchema,
        response: responseSchema("ApiVolunteerOpportunityGet#", true, false),
      },
    },
    async (request, reply) => {
      const volunteerId = request.params.id;
      if (volunteerId <= 0) {
        throw new BadRequestError(msg400);
      }

      const opportunityVolunteerRepository =
        fastify.db.opportunityVolunteerRepository;

      let opportunities = await opportunityVolunteerRepository.find({
        where: {
          volunteerId,
        },
        relations: ["opportunity"],
      });

      if (request.authUser?.role === UserRole.AGENT) {
        const orgScope = await getCallerOrganizationScope(
          request,
          request.authUser.personId,
        );
        if (orgScope.organizationIds.length > 0) {
          const [visibility, volunteer] = await Promise.all([
            resolveVolunteerVisibility(request),
            fastify.db.volunteerRepository.findOne({
              select: { id: true, personId: true, ownerAgentId: true },
              where: { id: volunteerId },
            }),
          ]);
          const isOrgScopedVolunteer =
            !!visibility?.excludePlatformPool ||
            (!!volunteer &&
              !visibility?.personIds.has(volunteer.personId) &&
              volunteer.ownerAgentId !== null &&
              !!visibility?.orgScopeAgentIds?.has(volunteer.ownerAgentId));
          if (isOrgScopedVolunteer) {
            const [readableAgentIds, groupScope] = await Promise.all([
              getCallerReadableAgentIds(request, request.authUser.personId),
              resolveGroupCoordinatorScope(request),
            ]);
            const allowedAgentIds = new Set([
              ...readableAgentIds,
              ...(groupScope?.agentIds ?? []),
            ]);
            opportunities = opportunities.filter(
              ({ opportunity }) =>
                opportunity?.agentId !== null &&
                opportunity?.agentId !== undefined &&
                allowedAgentIds.has(opportunity.agentId),
            );
          }
        }
      }

      const [, commutes] = await Promise.all([
        translateOpportunities(
          fastify,
          opportunities.map(({ opportunity }) => opportunity).filter(Boolean),
          requestLanguage(request.query),
        ),
        loadCommuteRangesForCaller(
          request,
          opportunities.map(({ volunteerId, opportunityId, opportunity }) => ({
            volunteerId,
            opportunityId,
            opportunityAgentId: opportunity?.agentId,
          })),
        ),
      ]);
      await maskForCaller(request, opportunities);
      const data = opportunities.map((opportunity) => ({
        ...volunteerOpportunityVolunteerDTO(opportunity),
        ...commuteFor(commutes, opportunity),
      }));

      return reply.status(200).send({
        message: `Opportunities for volunteer id:${volunteerId}.`,
        data,
      });
    },
  );

  fastify.patch<{
    Params: { id: number; m2mId: number };
    Reply: { message: string; data: ApiOpportunityVolunteerGet };
    Body: { status: OpportunityVolunteerStatusType };
  }>(
    "/:m2mId",
    {
      schema: {
        params: idmM2mIdParamSchema,
        body: opportunityVolunteerPatchSchema,
        response: responseSchema("ApiVolunteerOpportunityGet#"),
      },
    },
    async (request, reply) => {
      const groupScope = await assertCoordinatorOrGroupCoordinator(request);
      const { id: volunteerId, m2mId } = request.params;
      if (volunteerId <= 0 || m2mId <= 0) {
        throw new BadRequestError(msg400);
      }

      const opportunityVolunteerRepository =
        fastify.db.opportunityVolunteerRepository;

      const opportunity = await opportunityVolunteerRepository.findOne({
        where: { id: m2mId },
        relations:
          groupScope !== null
            ? [
                "opportunity",
                "opportunity.agent",
                "volunteer",
                "volunteer.ownerAgent",
              ]
            : ["opportunity"],
      });

      if (
        !opportunity ||
        (groupScope !== null &&
          (opportunity.volunteerId !== volunteerId ||
            !isAgentInGroup(groupScope, opportunity.opportunity?.agentId)))
      ) {
        throw new NotFoundError(msg404(m2mId, volunteerId));
      }
      if (groupScope !== null) {
        if (isInactive(opportunity.opportunity?.agent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
        const inSameGroup = areAgentsInSameGroup(
          groupScope,
          opportunity.opportunity?.agentId,
          opportunity.volunteer?.ownerAgentId,
        );
        if (inSameGroup && isInactive(opportunity.volunteer?.ownerAgent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
        if (
          !inSameGroup &&
          (!AGENT_SETTABLE_STATUSES.has(request.body.status) ||
            !AGENT_MATCH_STATUSES.has(opportunity.status))
        ) {
          throw new UnauthorizedError("Permission denied");
        }
      }

      opportunityVolunteerRepository.merge(opportunity, request.body);
      await opportunityVolunteerRepository.save(opportunity, {
        reload: true,
        data: { actorUserId: request.authUser?.id },
      });

      // After the save, whose audit-log entry keeps the original title.
      await translateOpportunities(
        fastify,
        [opportunity.opportunity].filter(Boolean),
        requestLanguage(request.query),
      );
      const data = volunteerOpportunityVolunteerDTO(opportunity);
      return reply.status(200).send({
        message: msg200(opportunity.opportunityId, volunteerId, "updated"),
        data,
      });
    },
  );

  fastify.delete<{
    Params: { id: number; m2mId: number };
    Reply: { message: string };
  }>(
    "/:m2mId",
    {
      schema: {
        params: idmM2mIdParamSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
            },
            required: ["message"],
          },
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      const groupScope = await assertCoordinatorOrGroupCoordinator(request);
      const { id: volunteerId, m2mId } = request.params;
      if (volunteerId <= 0 || m2mId <= 0) {
        throw new BadRequestError("Param id must ba a positive number");
      }

      const opportunityVolunteerRepository =
        fastify.db.opportunityVolunteerRepository;

      const opportunity = await opportunityVolunteerRepository.findOne({
        where: { id: m2mId },
        relations:
          groupScope !== null
            ? [
                "opportunity",
                "opportunity.agent",
                "volunteer",
                "volunteer.ownerAgent",
              ]
            : [],
      });

      if (
        !opportunity ||
        (groupScope !== null &&
          (opportunity.volunteerId !== volunteerId ||
            !isAgentInGroup(groupScope, opportunity.opportunity?.agentId)))
      ) {
        throw new NotFoundError(msg404(m2mId, volunteerId));
      }
      if (groupScope !== null) {
        if (isInactive(opportunity.opportunity?.agent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
        const inSameGroup = areAgentsInSameGroup(
          groupScope,
          opportunity.opportunity?.agentId,
          opportunity.volunteer?.ownerAgentId,
        );
        if (inSameGroup && isInactive(opportunity.volunteer?.ownerAgent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
        if (!inSameGroup && !AGENT_REMOVABLE_STATUSES.has(opportunity.status)) {
          throw new UnauthorizedError("Permission denied");
        }
      }

      await deleteMatch(
        opportunityVolunteerRepository.manager,
        opportunity,
        request.authUser?.id,
      );
      await updateVolunteerMatching(opportunity.volunteerId);
      await updateOpportunityMatching(opportunity.opportunityId);

      return reply.status(200).send({
        message: msg200(opportunity.opportunityId, volunteerId, "deleted"),
      });
    },
  );
}
