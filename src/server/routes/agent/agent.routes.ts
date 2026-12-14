import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ApiAgentCreateResponse,
  ApiAgentGetList,
  ApiAgentPatch,
  ApiAgentRegisterNew,
  ApiAgentTagCandidate,
  SortOrder,
  UserRole,
} from "need4deed-sdk";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  titleOrphanageAgent,
  UnauthorizedError,
} from "../../../config";
import Agent from "../../../data/entity/opportunity/agent.entity";
import VolunteerGroup from "../../../data/entity/volunteer-group.entity";
import { getDistrictCentroids } from "../../../data/utils/get-district";
import logger from "../../../logger";
import {
  dtoAgentGet,
  dtoAgentGetList,
  getAgentDistrictIdNeedingCentroid,
  parseAgentPatch,
} from "../../../services";
import {
  agentListQuerySchema,
  createAgentBodySchema,
  createAgentResponseSchema,
  idParamSchema,
  registerAgentConflictSchema,
  responseErrors,
  responseSchema,
} from "../../schema";
import {
  ParamsId,
  QuerystringAgentGetList,
  ReplyData,
  ReplyDataCount,
  ReplyMessage,
  RoutePrefix,
} from "../../types";
import {
  addAgentTypeServiceTranslations,
  addComments2Entity,
  assertAgentMemberOrStaffOr403,
  assertAgentVisible,
  assertRoleIn,
  createAddress,
  getAgentListWhereForCaller,
  getDistrictToAgentHandler,
  getSkipTake,
  isStaffRole,
  patchOrReplaceAddress,
  resolveAddressPostcode,
  syncAgentDistrictFromPostcode,
  updateAgentLanguages,
  updateAgentServices,
  updateBackfilledColumn,
} from "../../utils";
import { getAgentTagCandidates } from "../../utils/data/get-agent-tag-candidates";
import { VOLUNTEER_GROUP_LOCK_KEY } from "../../utils/data/link-agent-organization";
import {
  assertNotNeed4deedWebsite,
  findNeed4deedAgentId,
  isNeed4deedWebsite,
} from "../../utils/data/need4deed-agent";
import { canTagAgents } from "../../utils/data/tag-agents";
import { createAgent } from "../../utils/data/write-agent-registration";
import { maskPii } from "../../utils/pii/mask";
import { maskForCaller } from "../../utils/pii/pre-serialization";
import { agentDistrictRoutes } from "../district-map.routes";
import agentCommunicationRoutes from "./agent-communication.routes";
import agentExportRoutes from "./agent-export.routes";
import agentOpportunityRoutes from "./agent-opportunity.routes";
import agentStatisticsRoutes from "./agent-statistics.routes";
import agentVolunteerRoutes from "./agent-volunteer.routes";
import agentContactRoutes from "./contact.routes";
import agentMembershipRoutes from "./membership.routes";
import agentRegisterRoutes from "./register.routes";
import agentRegistrationLinkRoutes from "./registration-link.routes";
import agentVolunteerImportRoutes from "./volunteer-import.routes";

async function denyVolunteer(request: FastifyRequest): Promise<void> {
  const config = request.routeOptions.config as { public?: boolean };
  if (
    config?.public !== true &&
    request.authUser?.role === UserRole.VOLUNTEER
  ) {
    throw new UnauthorizedError();
  }
}

export default async function agentRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());
  fastify.addHook("onRequest", denyVolunteer);
  fastify.register(agentDistrictRoutes);

  fastify.register(agentRegisterRoutes, { prefix: RoutePrefix.REGISTER });

  fastify.register(agentMembershipRoutes, { prefix: RoutePrefix.MEMBERSHIP });

  fastify.register(agentCommunicationRoutes, {
    prefix: `/:id${RoutePrefix.COMMUNICATION}`,
  });

  fastify.register(agentOpportunityRoutes, {
    prefix: `/:id${RoutePrefix.OPPORTUNITY_LINKED}`,
  });

  fastify.register(agentVolunteerImportRoutes, {
    prefix: `/:id${RoutePrefix.VOLUNTEER_IMPORT}`,
  });

  fastify.register(agentRegistrationLinkRoutes, {
    prefix: `/:id${RoutePrefix.REGISTRATION_LINK}`,
  });

  fastify.register(agentExportRoutes);

  fastify.register(agentStatisticsRoutes);

  fastify.register(agentVolunteerRoutes, {
    prefix: `/:id${RoutePrefix.VOLUNTEER_LINKED}`,
  });

  fastify.register(agentContactRoutes, {
    prefix: `/:id${RoutePrefix.CONTACT}`,
  });

  fastify.get<{
    Querystring: QuerystringAgentGetList;
    Reply: ReplyDataCount<ApiAgentGetList[]>;
  }>(
    "/",
    {
      schema: {
        querystring: agentListQuerySchema,
        response: responseSchema("ApiAgentGetList#", true),
      },
    },
    async (request, reply) => {
      logger.debug(`GET /agent: request.query:${Object.keys(request.query)}`);
      const { page, limit, sortOrder, filter } = request.query;
      const [skip, take] = getSkipTake({ page, limit });
      const { where, visibility } = await getAgentListWhereForCaller(
        request,
        filter,
      );

      logger.debug(
        `GET /agent: filters:${JSON.stringify(filter)}, skip:${skip}, take:${take}`,
      );

      const agentRepository = fastify.db.agentRepository;
      const relations = [
        "address.postcode",
        "district",
        "agentType",
        "opportunity.opportunityVolunteer",
        "agentPerson.person",
        "organization",
      ];
      const [agents, count] = await agentRepository.findAndCount({
        where,
        relations,
        skip,
        take,
        order: sortOrder
          ? { id: sortOrder === SortOrder.NewToOld ? "DESC" : "ASC" }
          : undefined,
      });

      const { addDistrictToAgent, updates } = getDistrictToAgentHandler();
      const agentsDistrict = await Promise.all(agents.map(addDistrictToAgent));
      await addAgentTypeServiceTranslations(agentsDistrict);

      await updateBackfilledColumn(agentRepository, updates, "districtId");

      if (visibility) {
        maskPii(agentsDistrict, visibility);
      }

      const neededDistrictIds = new Map(
        agentsDistrict.map((agent) => [
          agent.id,
          getAgentDistrictIdNeedingCentroid(agent),
        ]),
      );
      const districtCentroids = await getDistrictCentroids([
        ...new Set(
          [...neededDistrictIds.values()].filter(
            (id): id is number => id !== undefined,
          ),
        ),
      ]);

      const data = agentsDistrict.map((agent) => {
        const districtId = neededDistrictIds.get(agent.id);
        return dtoAgentGetList(
          agent,
          districtId !== undefined
            ? districtCentroids.get(districtId)
            : undefined,
        );
      });

      return reply.status(200).send({
        message: `Agents page:${page || 1} fetched successfully`,
        data,
        count,
      });
    },
  );

  fastify.post<{
    Body: ApiAgentRegisterNew;
    Reply: ReplyData<ApiAgentCreateResponse>;
  }>(
    "/",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        body: createAgentBodySchema,
        response: {
          201: createAgentResponseSchema,
          ...responseErrors,
          409: registerAgentConflictSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await createAgent(request.body);
      return reply.status(201).send({
        message: "Agent created successfully.",
        data: result,
      });
    },
  );

  fastify.get<{
    Querystring: { search?: string };
    Reply: ReplyData<ApiAgentTagCandidate[]>;
  }>(
    "/tag-candidates",
    {
      schema: {
        querystring: {
          type: "object",
          properties: { search: { type: "string", maxLength: 100 } },
          additionalProperties: false,
        },
        response: responseSchema("ApiAgentTagCandidate#", true, false),
      },
    },
    async (request, reply) => {
      if (!canTagAgents(request.authUser?.role)) {
        throw new UnauthorizedError();
      }
      const data = await getAgentTagCandidates(request, request.query.search);
      return reply.status(200).send({ message: "Tag candidates.", data });
    },
  );

  fastify.get<{
    Params: ParamsId;
    Reply: ReplyData<ReturnType<typeof dtoAgentGet>>;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: responseSchema("ApiAgentGet#"),
      },
    },
    async (request, reply) => {
      const { id } = request.params;

      const agentRepository = fastify.db.agentRepository;
      const relations = [
        "address.postcode",
        "district",
        "agentType",
        "agentService.service",
        "opportunity.opportunityVolunteer",
        "organization.address.postcode",
        "agentPerson.person.address.postcode",
        "agentLanguage.language",
      ];
      const agent = await agentRepository.findOne({ where: { id }, relations });
      if (!agent) {
        throw new NotFoundError(`Agent (id:${id}) not found.`);
      }

      assertAgentVisible(agent, request.authUser?.role);

      const { addDistrictToAgent, updates } = getDistrictToAgentHandler();
      const agentDistrict = await addDistrictToAgent(agent);
      const agentComments = await addComments2Entity(agentDistrict);
      await addAgentTypeServiceTranslations([agentComments]);

      await updateBackfilledColumn(agentRepository, updates, "districtId");

      await maskForCaller(request, agentComments);

      const districtIdNeedingCentroid =
        getAgentDistrictIdNeedingCentroid(agentComments);
      const districtCentroid = districtIdNeedingCentroid
        ? (await getDistrictCentroids([districtIdNeedingCentroid])).get(
            districtIdNeedingCentroid,
          )
        : undefined;

      return reply.status(200).send({
        message: `Agent (id:${id}) fetched successfully`,
        data: dtoAgentGet(agentComments, districtCentroid),
      });
    },
  );

  fastify.patch<{ Params: ParamsId; Body: ApiAgentPatch; Reply: null }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiAgentPatch#" },
        response: responseSchema({ statusCode: 204 }),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      logger.debug(`PATCH /agent/${id}, fields:${Object.keys(request.body)}`);

      assertRoleIn(request);

      const agentRepository = fastify.db.agentRepository;
      const agent = await agentRepository.findOneBy({ id });

      if (!agent) {
        throw new NotFoundError(`Agent (id:${id}) not found.`);
      }

      await assertAgentMemberOrStaffOr403(
        request,
        id,
        "Only active members of this agent can edit its organization details.",
      );

      const orgChanged =
        request.body.organizationId !== undefined &&
        request.body.organizationId !== agent.organizationId;
      const engagementChanged =
        request.body.statusEngagement !== undefined &&
        request.body.statusEngagement !== agent.engagementStatus;
      const trustChanged =
        request.body.trustLevel !== undefined &&
        request.body.trustLevel !== agent.trustLevel;
      if (
        !isStaffRole(request.authUser?.role) &&
        (orgChanged || engagementChanged || trustChanged)
      ) {
        throw new UnauthorizedError(
          "Only staff can change organization, engagement status, or trust level.",
        );
      }

      if (!isNeed4deedWebsite(agent.website)) {
        assertNotNeed4deedWebsite(request.body.website);
      }

      const { addressStreet, addressPostcode, languages, serviceIds } =
        request.body;

      await agentRepository.manager.transaction(async (manager) => {
        if (orgChanged && request.body.organizationId !== null) {
          await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            VOLUNTEER_GROUP_LOCK_KEY,
          ]);
          const targetOrgHasGroup = await manager.existsBy(VolunteerGroup, {
            organizationId: request.body.organizationId,
          });
          if (targetOrgHasGroup) {
            if (await manager.existsBy(VolunteerGroup, { agentId: id })) {
              throw new ConflictError(
                `Agent (id:${id}) already belongs to a group and cannot join a grouped organization.`,
              );
            }
            const need4deedAgentId = await findNeed4deedAgentId(manager);
            if (
              agent.title === titleOrphanageAgent ||
              (need4deedAgentId !== null && id === need4deedAgentId) ||
              isNeed4deedWebsite(agent.website)
            ) {
              throw new BadRequestError(
                "Need4deed's own agent cannot join a grouped organization.",
              );
            }
          }
        }
        const current = await manager.getRepository(Agent).findOne({
          where: { id },
          lock: { mode: "pessimistic_write" },
        });
        if (!current) {
          throw new NotFoundError(`Agent (id:${id}) not found.`);
        }
        Object.assign(agent, current);

        const postcodeData = await resolveAddressPostcode(
          addressPostcode,
          manager,
        );

        if (addressStreet || addressPostcode) {
          const addressData = addressStreet ? { street: addressStreet } : {};

          if (agent.addressId) {
            const addressId = await patchOrReplaceAddress(
              { entity: Agent, id },
              { id: agent.addressId, ...addressData },
              postcodeData,
              manager,
            );
            if (!addressId) {
              throw new BadRequestError(
                `Address (id=${agent.addressId}) not updated.`,
              );
            }
            agent.addressId = addressId;
          } else {
            const address = await createAddress(
              addressData,
              postcodeData,
              manager,
            );
            if (!address) {
              throw new BadRequestError(
                `Address for agent (id=${id}) not created; a valid postcode is required.`,
              );
            }
            agent.addressId = address.id;
          }
        }

        Object.assign(agent, parseAgentPatch(request.body));

        if (postcodeData.id) {
          await syncAgentDistrictFromPostcode(agent, postcodeData.id, manager);
        }

        await manager.getRepository(Agent).save(agent);

        if (languages) {
          await updateAgentLanguages(id, languages, manager);
        }

        if (serviceIds) {
          await updateAgentServices(id, serviceIds, manager);
        }
      });

      return reply.status(204).send();
    },
  );

  fastify.delete<{ Params: ParamsId; Reply: ReplyMessage }>(
    "/:id",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        params: idParamSchema,
        response: responseSchema(""),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const agentRepository = fastify.db.agentRepository;
      const agent = await agentRepository.findOneBy({ id });

      if (!agent) {
        throw new NotFoundError(`Agent (id:${id}) not found.`);
      }

      if (await fastify.db.volunteerGroupRepository.existsBy({ agentId: id })) {
        throw new ConflictError(
          `Agent (id:${id}) belongs to a group. Remove the group first.`,
        );
      }

      try {
        await agentRepository.delete({ id });
      } catch (err) {
        const pgErr = err as {
          code?: string;
          table?: string;
          detail?: string;
        };
        if (
          pgErr.code === "23503" &&
          (pgErr.table === "volunteer_group" ||
            pgErr.detail?.includes("volunteer_group"))
        ) {
          throw new ConflictError(
            `Agent (id:${id}) belongs to a group. Remove the group first.`,
          );
        }
        throw err;
      }

      return reply.status(200).send({
        message: `Agent (id:${id}) deleted successfully`,
      });
    },
  );
}
