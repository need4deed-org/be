import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  AgentMembershipStatus,
  ApiOpportunityGet,
  ApiOpportunityGetList,
  ApiOpportunityOtherGetList,
  ApiOpportunityPatch,
  CommunicationType,
  EntityTableName,
  Lang,
  OpportunityFormDataWithAgentSubmitter,
  OpportunityLegacyFormData,
  OpportunityLegacyType,
  OpportunitySortField,
  OpportunityType,
  SortOrder,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import { dataSource } from "../../../data/data-source";
import Comment from "../../../data/entity/comment.entity";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import DealActivity from "../../../data/entity/m2m/deal-activity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import DealSkill from "../../../data/entity/m2m/deal-skill";
import DealTimeslot from "../../../data/entity/m2m/deal-timeslot";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Onetimer from "../../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import {
  hasActiveMembership,
  logMatchChangeSafely,
  logOpportunityChanges,
  OpportunityChange,
  opportunityChangeDetail,
  updateVolunteerMatching,
} from "../../../data/utils";
import {
  getDistrictCentroids,
  getDistrictFromPostcode,
} from "../../../data/utils/get-district";
import logger from "../../../logger";
import {
  accompanyingParserOpportunity,
  dtoOpportunityGet,
  getOpportunityDistrictIdNeedingCentroid,
  parseBerlinDatetime,
  parseOpportunity,
  parseOpportunityLegacy,
} from "../../../services";
import { dealParserOpportunityCreate } from "../../../services/dto/parser-deal-opportunity-create";
import {
  assertAddressAllowedForType,
  newOpportunityAddress,
  parseOpportunityAddress,
} from "../../../services/dto/parser-opportunity-address";
import {
  assertOpportunityTextLengths,
  assertValidMainCommunicationLanguages,
} from "../../../services/dto/parser-opportunity-patch-data";
import { getDateObj } from "../../../services/utils";
import {
  idParamSchema,
  langQuerySchema,
  opportunityCreateBodySchema,
  opportunityCreateResponseSchema,
  opportunityListQuerySchema,
  otherOpportunityListQuerySchema,
  responseSchema,
} from "../../schema";
import {
  ParamsId,
  QuerystringOpportunityList,
  ReplyData,
  ReplyDataCount,
  ReplyMessage,
  RoutePrefix,
} from "../../types";
import {
  addAgentTypeServiceTranslations,
  addComments2Entity,
  alertOnChange,
  andIntoWhere,
  areAgentsInSameGroup,
  assertAgentCanReadOpportunity,
  assertAgentMemberOrStaffOr403,
  assertAppointmentNotTooSoon,
  assertCommuteFilterAccess,
  assertCoordinatorOrGroupCoordinator,
  assertRoleIn,
  getAgentOpportunityEditNotificationText,
  getDistrictToAgentHandler,
  getDistrictToOpportunityHandler,
  getEntitySnapshot,
  getOpportunityListWhere,
  getOpportunityNotificationText,
  getOpportunityOrphanageAgent,
  getOrCreateTimeslot,
  getPostcode,
  getSkipTake,
  impliesAgentSearching,
  intersectAgentIds,
  isActiveAgentMember,
  isAgentAdminInGroupScope,
  isAgentInGroup,
  isAgentInGroupScope,
  isInactive,
  isStaffRole,
  parseAgentIdsFilter,
  patchEntity,
  resolveGroupCoordinatorScope,
  setAgentSearching,
  syncOnetimeTimeslot,
  updateBackfilledColumn,
  updateOptionList,
  upsertOnetimer,
  writeOpportunityLegacy,
} from "../../utils";
import { engagementChangeDetail } from "../../utils/data/engagement-change-detail";
import {
  addTranslatedFields,
  createAddress,
  patchAddress,
} from "../../utils/data/for-routes";
import { getCallerMatchStatus } from "../../utils/data/get-caller-match-status";
import { getCallerReadableAgentIds } from "../../utils/data/get-caller-organization-scope";
import { getOtherOpportunities } from "../../utils/data/get-other-opportunities";
import { logEmailCommunication } from "../../utils/data/log-email-communication";
import {
  dtoOpportunityListForCaller,
  loadOpportunityList,
} from "../../utils/data/opportunity-list";
import {
  applyVolunteerOpportunityScope,
  assertOwnedVolunteerSeesOpportunity,
} from "../../utils/data/owned-volunteer-scope";
import {
  editLanguage,
  requestLanguage,
} from "../../utils/data/request-language";
import { syncEngagementForMatchChange } from "../../utils/data/sync-volunteer-engagement";
import {
  divertTranslatedEdits,
  queueOpportunityTranslation,
  translateOpportunities,
} from "../../utils/data/translate-opportunities";
import { canSeeOpportunityDescription } from "../../utils/pii/accompanying-description";
import { isOwnAddressVisible } from "../../utils/pii/own-address";
import {
  maskForCaller,
  resolveCallerMask,
} from "../../utils/pii/pre-serialization";
import { opportunityDistrictRoutes } from "../district-map.routes";
import opportunityAuditLogRoutes from "./audit-log.routes";
import opportunityFeedbackRoutes from "./feedback.routes";
import opportunityLegacyRoutes from "./legacy.routes";
import opportunityRecommendedVolunteerRoutes from "./opportunity-recommended-volunteer.routes";
import opportunityOpportunityVolunteerRoutes from "./opportunity-volunteer.routes";

async function sendNewOpportunityEmail(
  fastify: FastifyInstance,
  id: number,
  relations: string[],
  notifyFn: (opp: Opportunity) => Promise<void>,
  label: string,
): Promise<void> {
  const opp = await fastify.db.opportunityRepository.findOne({
    where: { id },
    relationLoadStrategy: "query",
    relations,
  });
  if (!opp) {
    return;
  }
  const alreadySent = await fastify.db.communicationRepository.findOne({
    where: {
      opportunityId: id,
      communicationType: CommunicationType.OPPORTUNITY_CONFIRMATION,
    },
  });
  if (alreadySent) {
    return;
  }
  const comm = await logEmailCommunication(
    fastify.db.communicationRepository,
    CommunicationType.OPPORTUNITY_CONFIRMATION,
    { opportunityId: id },
  );
  try {
    await notifyFn(opp);
  } catch (sendErr) {
    await fastify.db.communicationRepository.remove(comm).catch((removeErr) => {
      logger.error(
        `${label} dedup rollback failed (opp ${id}, comm ${comm.id}): ${removeErr}`,
      );
    });
    throw sendErr;
  }
}

async function clearStaleAccompanying(
  manager: EntityManager,
  opportunity: Opportunity,
  {
    alsoClearOnetimer,
    keepDistrict = false,
  }: { alsoClearOnetimer: boolean; keepDistrict?: boolean },
): Promise<void> {
  await manager.update(Opportunity, opportunity.id, {
    accompanyingId: null,
    ...(alsoClearOnetimer ? { onetimerId: null } : {}),
    ...(opportunity.type === OpportunityType.ACCOMPANYING && !keepDistrict
      ? { districtId: null }
      : {}),
  });
  if (opportunity.accompanyingId) {
    await manager.delete(Accompanying, opportunity.accompanyingId);
  }
  if (alsoClearOnetimer && opportunity.onetimerId) {
    await manager.delete(Onetimer, opportunity.onetimerId);
  }
}

async function upsertOwnAddress(
  manager: EntityManager,
  opportunity: Opportunity,
  address: Pick<Address, "street" | "city" | "postcodeId">,
): Promise<void> {
  const { postcodeId, ...fields } = address;
  let addressId = opportunity.addressId;
  if (addressId) {
    await patchAddress(
      { id: addressId, ...fields },
      { id: postcodeId },
      manager,
    );
  } else {
    addressId = (await createAddress(fields, { id: postcodeId }, manager))?.id;
  }
  await storeDistrictOfPostcode(manager, opportunity.id, postcodeId, {
    addressId,
  });
}

async function storeDistrictOfPostcode(
  manager: EntityManager,
  opportunityId: number,
  postcodeId: number,
  alongside: Partial<Opportunity> = {},
): Promise<void> {
  const district = await getDistrictFromPostcode(postcodeId, manager);
  await manager.update(Opportunity, opportunityId, {
    ...alongside,
    districtId: district?.id ?? null,
  });
}

async function removeOwnAddress(
  manager: EntityManager,
  opportunity: Opportunity,
): Promise<void> {
  if (!opportunity.addressId) {
    return;
  }
  await manager.update(Opportunity, opportunity.id, {
    addressId: null,
    districtId: null,
  });
  await manager.delete(Address, opportunity.addressId);
}

// The stored district follows the appointment postcode (be#1210); a postcode
// without a district link leaves it to the backfill.
async function syncAppointmentDistrict(
  manager: EntityManager,
  opportunityId: number,
): Promise<void> {
  const opportunity = await manager.findOne(Opportunity, {
    where: { id: opportunityId },
    relations: ["accompanying"],
  });
  const postcodeId = opportunity?.accompanying?.postcodeId;
  if (postcodeId) {
    await storeDistrictOfPostcode(manager, opportunityId, postcodeId);
  }
}

export default async function opportunityRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());
  fastify.register(opportunityDistrictRoutes);

  await fastify.register(opportunityLegacyRoutes, {
    prefix: RoutePrefix.LEGACY,
  });

  await fastify.register(opportunityOpportunityVolunteerRoutes, {
    prefix: `:id${RoutePrefix.VOLUNTEER_LINKED}`,
  });

  await fastify.register(opportunityAuditLogRoutes, {
    prefix: `:id${RoutePrefix.AUDIT_LOG}`,
  });

  await fastify.register(opportunityFeedbackRoutes, {
    prefix: `:id${RoutePrefix.FEEDBACK}`,
  });

  await fastify.register(opportunityRecommendedVolunteerRoutes, {
    prefix: `:id${RoutePrefix.RECOMMENDED_VOLUNTEERS}`,
  });

  fastify.get<{
    Querystring: {
      page?: number;
      limit?: number;
      search?: string;
      language?: string;
    };
    Reply: ReplyDataCount<ApiOpportunityOtherGetList[]>;
  }>(
    "/other",
    {
      schema: {
        querystring: otherOpportunityListQuerySchema,
        response: responseSchema("ApiOpportunityOtherGetList#", true),
      },
    },
    async (request, reply) => {
      if (request.authUser?.role !== UserRole.AGENT) {
        throw new UnauthorizedError();
      }
      const [skip, take] = getSkipTake({
        page: request.query.page,
        limit: request.query.limit,
      });
      const { data, count } = await getOtherOpportunities(request, {
        skip,
        take,
        search: request.query.search,
        language: requestLanguage(request.query),
      });
      return reply
        .status(200)
        .send({ message: "Other opportunities.", data, count });
    },
  );

  fastify.get<{
    Params: ParamsId;
    Querystring: { language?: string };
    Replay: ReplyData<ApiOpportunityGet>;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        response: responseSchema("ApiOpportunityGet#"),
      },
    },
    async (request, reply) => {
      const id = request.params.id;
      const relations = [
        "address.postcode.districtPostcode",
        "accompanying.postcode.districtPostcode",
        "deal.postcode",
        "onetimer",
        "deal.dealLanguage.language",
        "deal.dealActivity.activity",
        "deal.dealSkill.skill",
        "deal.dealDistrict.district",
        "deal.dealTimeslot.timeslot",
        "agent.agentPerson.person.address.postcode",
        "agent.address.postcode",
        "agent.district",
        "agent.agentType",
        "contactPerson",
        "submittedByPerson.agentPerson",
        "originalLanguage",
        "opportunityVolunteer",
      ];

      const opportunityRepository = fastify.db.opportunityRepository;
      const opportunity = await opportunityRepository.findOne({
        where: { id },
        relations,
        relationLoadStrategy: "query",
      });

      if (!opportunity) {
        throw new NotFoundError(`Opportunity (id:${id}) not found.`);
      }
      await assertAgentCanReadOpportunity(request, id, opportunity.agentId);
      await assertOwnedVolunteerSeesOpportunity(
        request,
        id,
        opportunity.agentId,
        opportunity.opportunityVolunteer,
      );

      const opportunityComments: Opportunity & { comments: Comment[] } =
        await addComments2Entity(opportunity);

      if (!opportunityComments.agent) {
        const agent = await getOpportunityOrphanageAgent();
        await opportunityRepository.update({ id }, { agentId: agent.id });
        opportunityComments.agent = agent;
        logger.warn(
          `Opportunity (id:${id}) has no agent, adding to orphanage agent.`,
        );
      }
      const { addDistrictToAgent, updates: districtUpdates } =
        getDistrictToAgentHandler(true);
      Object.assign(
        opportunityComments.agent,
        await addDistrictToAgent(opportunityComments.agent),
      );
      await addAgentTypeServiceTranslations([opportunityComments.agent]);

      if (districtUpdates.length) {
        const agentRepository = fastify.db.agentRepository;
        await agentRepository.save(districtUpdates);
      }

      const { addDistrictToOpportunity, updates: opportunityUpdates } =
        getDistrictToOpportunityHandler();
      Object.assign(
        opportunityComments,
        await addDistrictToOpportunity(opportunityComments),
      );

      await updateBackfilledColumn(
        fastify.db.opportunityRepository,
        opportunityUpdates,
        "districtId",
      );

      await translateOpportunities(
        fastify,
        [opportunityComments],
        requestLanguage(request.query),
      );

      await maskForCaller(request, opportunityComments);

      const districtIdNeedingCentroid =
        getOpportunityDistrictIdNeedingCentroid(opportunityComments);
      const districtCentroid =
        districtIdNeedingCentroid !== undefined
          ? (await getDistrictCentroids([districtIdNeedingCentroid])).get(
              districtIdNeedingCentroid,
            )
          : undefined;

      const myMatchStatus = await getCallerMatchStatus(request, id);
      const data = {
        ...dtoOpportunityGet(opportunityComments, districtCentroid),
        ...(myMatchStatus !== undefined && { myMatchStatus }),
      };
      const callerMask = await resolveCallerMask(request);
      const isOwnOpportunity = isOwnAddressVisible(callerMask, id);
      if (!isOwnOpportunity) {
        data.address = null;
      }
      if (
        !canSeeOpportunityDescription(
          opportunityComments.type,
          request.authUser?.role,
          myMatchStatus,
          isOwnOpportunity,
        )
      ) {
        data.description = "";
      }

      return reply.status(200).send({ message: `Opportunity id:${id}`, data });
    },
  );

  fastify.get<{
    Querystring: QuerystringOpportunityList;
    Reply: ReplyDataCount<ApiOpportunityGetList[]>;
  }>(
    "/",
    {
      schema: {
        querystring: opportunityListQuerySchema,
        response: responseSchema("ApiOpportunityGetList#", true),
      },
    },
    async (request, reply) => {
      assertCommuteFilterAccess(request.query.filter, request.authUser?.role);
      const [skip, take] = getSkipTake({
        page: request.query.page,
        limit: request.query.limit,
      });
      const order =
        request.query.sortOrder === SortOrder.NewToOld
          ? { order: { createdAt: "DESC" } as const }
          : request.query.sortOrder === SortOrder.OldToNew
            ? { order: { createdAt: "ASC" } as const }
            : undefined;

      const message = `Opportunities page:${request.query.page}.`;

      const groupScope = await resolveGroupCoordinatorScope(request);
      const readableAgentIds =
        request.authUser?.role === UserRole.AGENT
          ? await getCallerReadableAgentIds(request, request.authUser.personId)
          : null;
      const callerAgentIds = groupScope
        ? [...new Set([...groupScope.agentIds, ...(readableAgentIds ?? [])])]
        : readableAgentIds;
      const requestedAgentIds = parseAgentIdsFilter(
        request.query.filter?.agent,
      );
      const agentIds = intersectAgentIds(callerAgentIds, requestedAgentIds);
      if (agentIds?.length === 0) {
        return reply.status(200).send({
          message,
          data: [],
          count: 0,
        });
      }

      const searchComments = isStaffRole(request.authUser?.role)
        ? true
        : (groupScope?.agentIds ?? false);
      const where = await getOpportunityListWhere(
        request.query.filter,
        requestLanguage(request.query),
        request.query,
        searchComments,
      );
      if (agentIds) {
        andIntoWhere(where, "agentId", In(agentIds));
      }
      await applyVolunteerOpportunityScope(request, where);

      logger.debug(
        `GET /opportunities called. options: ${JSON.stringify({ where })}`,
      );

      const opportunityRepository = fastify.db.opportunityRepository;

      const [pageRows, count] =
        request.query.sortBy === OpportunitySortField.START_DATE
          ? await opportunityRepository
              .createQueryBuilder("opportunity")
              .setFindOptions({
                where,
                select: { id: true, createdAt: true },
                skip,
                take,
              })
              .leftJoinAndSelect("opportunity.onetimer", "onetimerSort")
              .orderBy(
                "onetimerSort.date",
                request.query.sortOrder === SortOrder.OldToNew ? "ASC" : "DESC",
                "NULLS LAST",
              )
              .getManyAndCount()
          : await opportunityRepository.findAndCount({
              where,
              select: { id: true, createdAt: true },
              skip,
              take,
              ...(order ? order : {}),
            });

      const data = await dtoOpportunityListForCaller(
        fastify,
        request,
        await loadOpportunityList(
          fastify,
          pageRows.map(({ id }) => id),
        ),
        requestLanguage(request.query),
      );

      return reply.status(200).send({
        message,
        data,
        count,
      });
    },
  );

  fastify.post<{
    Body: OpportunityFormDataWithAgentSubmitter;
    Reply: ReplyData<{ id: number }>;
  }>(
    "/",
    {
      schema: {
        body: opportunityCreateBodySchema,
        response: opportunityCreateResponseSchema,
      },
    },
    async (request, reply) => {
      assertRoleIn(request);

      const body = request.body;

      const agentId = body.agent_id;
      if (!agentId) {
        throw new BadRequestError("agent_id is required.");
      }
      const agent = await fastify.db.agentRepository.findOne({
        where: { id: agentId },
        relations: ["address.postcode", "agentPerson"],
      });
      if (!agent) {
        throw new NotFoundError("The selected NGO could not be found.");
      }

      if (!agent.address?.postcode?.value) {
        throw new BadRequestError(
          "The selected NGO's address must include a postcode before creating an opportunity.",
        );
      }

      await assertAgentMemberOrStaffOr403(
        request,
        agentId,
        "Agents can only create opportunities for their own agent.",
      );
      if (
        (await resolveGroupCoordinatorScope(request)) !== null &&
        isInactive(agent)
      ) {
        throw new UnauthorizedError("This NGO is inactive.");
      }

      const legacyBody = body as unknown as OpportunityLegacyFormData;
      const opportunity = await parseOpportunityLegacy(legacyBody);
      assertAddressAllowedForType(opportunity.type, body.address);
      if (body.address) {
        opportunity.address = await newOpportunityAddress(body.address);
        opportunity.districtId = undefined;
      }
      opportunity.deal = await dealParserOpportunityCreate(
        body,
        agent.address?.postcode?.value,
      );

      opportunity.accompanying = undefined;
      opportunity.onetimer = undefined;

      if (body.opportunity_type === OpportunityLegacyType.ACCOMPANYING) {
        opportunity.accompanying =
          await accompanyingParserOpportunity(legacyBody);
        opportunity.onetimer = new Onetimer({
          date: parseBerlinDatetime(legacyBody.accomp_datetime),
        });
        assertAppointmentNotTooSoon(
          opportunity.onetimer.date,
          request.authUser?.role,
        );
      } else if (opportunity.type === OpportunityType.EVENTS) {
        opportunity.onetimer = new Onetimer({
          date: parseBerlinDatetime(legacyBody.onetime_date_time),
        });
      }

      opportunity.agentId = agentId;
      opportunity.submittedByPersonId =
        body.submitted_by_id ?? request.authUser?.personId;
      opportunity.contactPersonId = hasActiveMembership(
        agent,
        opportunity.submittedByPersonId,
      )
        ? opportunity.submittedByPersonId
        : agent.representative?.personId;

      opportunity.agent = agent;
      const { addDistrictToOpportunity } = getDistrictToOpportunityHandler();
      Object.assign(opportunity, await addDistrictToOpportunity(opportunity));

      const id = await writeOpportunityLegacy(
        opportunity,
        requestLanguage(request.body),
      );

      fastify.notify.arrival(getOpportunityNotificationText(opportunity.title));

      if (body.opportunity_type === OpportunityLegacyType.VOLUNTEERING) {
        (async () => {
          try {
            await sendNewOpportunityEmail(
              fastify,
              id,
              [
                "submittedByPerson",
                "submittedByPerson.users",
                "contactPerson",
                "contactPerson.users",
                "agent.agentPerson.person",
                "agent.agentPerson.person.users",
              ],
              (opp) => fastify.notify.emailNewRegular(opp),
              "emailNewRegular",
            );
          } catch (err) {
            logger.error(
              `emailNewRegular side-effect failed (opp ${id}): ${err}`,
            );
          }
        })();
      } else if (body.opportunity_type === OpportunityLegacyType.ACCOMPANYING) {
        (async () => {
          try {
            await sendNewOpportunityEmail(
              fastify,
              id,
              [
                "accompanying",
                "accompanying.postcode",
                "onetimer",
                "deal.dealLanguage.language",
                "submittedByPerson",
                "submittedByPerson.users",
                "contactPerson",
                "contactPerson.users",
                "agent.agentPerson.person",
                "agent.agentPerson.person.users",
                "district",
              ],
              async (opp) => {
                await addTranslatedFields([opp], Lang.DE);
                await fastify.notify.emailNewAccompanying(opp);
              },
              "emailNewAccompanying",
            );
          } catch (err) {
            logger.error(
              `emailNewAccompanying side-effect failed (opp ${id}): ${err}`,
            );
          }
        })();
      }

      return reply.status(201).send({
        message: `Opportunity (${id}) created.`,
        data: { id },
      });
    },
  );

  fastify.patch<{
    Params: ParamsId;
    Querystring: { language?: string };
    Body: ApiOpportunityPatch;
    Reply: null;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        body: { $ref: "ApiVolunteerOpportunityPatch#" },
        response: responseSchema({ statusCode: 204 }),
      },
    },
    async (request, reply) => {
      assertRoleIn(request);
      const role = request.authUser?.role;

      const id = request.params.id;

      const opportunityRepository = fastify.db.opportunityRepository;
      const opportunity = await opportunityRepository.findOne({
        where: { id },
        relations: { agent: true },
      });

      if (!opportunity) {
        throw new NotFoundError(`Opportunity (id:${id}) not found.`);
      }

      const groupScope = await resolveGroupCoordinatorScope(request);
      if (groupScope !== null) {
        if (!isAgentInGroupScope(groupScope, opportunity.agentId)) {
          throw new NotFoundError(`Opportunity (id:${id}) not found.`);
        }
        const isGroupOpp = isAgentInGroup(groupScope, opportunity.agentId);
        if (isGroupOpp && isInactive(opportunity.agent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
        const body = request.body as Record<string, unknown>;
        const agentBody = body.agent as { id?: number } | undefined;
        if (
          agentBody?.id !== undefined &&
          agentBody.id !== opportunity.agentId
        ) {
          const canMove = isGroupOpp
            ? areAgentsInSameGroup(
                groupScope,
                opportunity.agentId,
                agentBody.id,
              )
            : groupScope.ownAgentIds.includes(agentBody.id);
          if (!canMove) {
            throw new UnauthorizedError(
              isGroupOpp
                ? "Group coordinators can only move an opportunity within their group."
                : "Agents can only move an opportunity to another NGO they belong to.",
            );
          }
          if (isGroupOpp || isAgentInGroup(groupScope, agentBody.id)) {
            const targetAgent = await fastify.db.agentRepository.findOne({
              select: { id: true, engagementStatus: true },
              where: { id: agentBody.id },
            });
            if (isInactive(targetAgent)) {
              throw new UnauthorizedError("This NGO is inactive.");
            }
          }
        }
      } else if (role === UserRole.AGENT) {
        if (!(await isActiveAgentMember(request, opportunity.agentId))) {
          throw new UnauthorizedError(
            "Agents can only update opportunities belonging to their own agent.",
          );
        }

        const body = request.body as Record<string, unknown>;
        const agentBody = body.agent as { id?: number } | undefined;
        if (
          agentBody?.id !== undefined &&
          agentBody.id !== opportunity.agentId &&
          !(await isActiveAgentMember(request, agentBody.id))
        ) {
          throw new UnauthorizedError(
            "Agents can only move an opportunity to another NGO they belong to.",
          );
        }
      }

      const dealId = opportunity.dealId;
      if (!dealId) {
        throw new Error(`Opportunity id:${id} is lacking a deal.`);
      }

      await assertValidMainCommunicationLanguages(
        request.body.languagesMain,
        fastify.db.languageRepository,
      );

      const {
        opportunity: opportunityObj,
        agent,
        accompanying,
        onetimerDate,
        languages,
        schedule,
        skills,
        activities,
      } = parseOpportunity(request.body);
      const agentLinkId = request.body.agent?.id;
      const contactLinkId = request.body.contact?.id;

      if (
        request.body.opportunity_type === OpportunityType.ACCOMPANYING &&
        !opportunity.accompanyingId
      ) {
        const details = request.body.accompanyingDetails;
        if (!details) {
          throw new BadRequestError(
            'Accompanying details are required when changing opportunity type to "accompanying".',
          );
        }
        const requiredFields = [
          "appointmentAddress",
          "appointmentDate",
          "appointmentTime",
          "refugeeName",
          "appointmentPostcode",
          "appointmentLanguage",
        ] as const;
        const missing = requiredFields.filter(
          (f) => !details[f as keyof typeof details],
        );
        if (missing.length > 0) {
          throw new BadRequestError(`Missing required accompanying fields`);
        }
      }

      const effectiveType = request.body.opportunity_type ?? opportunity.type;
      const switchedToAccompanying =
        request.body.opportunity_type === OpportunityType.ACCOMPANYING &&
        opportunity.type !== OpportunityType.ACCOMPANYING;
      assertAddressAllowedForType(effectiveType, request.body.address);
      if (effectiveType === OpportunityType.ACCOMPANYING && onetimerDate) {
        const current = opportunity.onetimerId
          ? await fastify.db.onetimerRepository.findOneBy({
              id: opportunity.onetimerId,
            })
          : null;
        assertAppointmentNotTooSoon(onetimerDate, role, current?.date);
      }
      const submitted = {
        title: opportunityObj?.title,
        info: opportunityObj?.info,
      };

      if (opportunityObj) {
        if (effectiveType === OpportunityType.ACCOMPANYING) {
          if (
            opportunityObj.infoConfidential === undefined &&
            !opportunity.infoConfidential &&
            opportunity.info
          ) {
            opportunityObj.infoConfidential = opportunity.info;
          }
          opportunityObj.info = null;
        } else {
          if (
            opportunityObj.info === undefined &&
            opportunity.type === OpportunityType.ACCOMPANYING &&
            !opportunity.info &&
            opportunity.infoConfidential
          ) {
            opportunityObj.info = opportunity.infoConfidential;
          }
          opportunityObj.infoConfidential = null;
        }
      }

      if (
        effectiveType === OpportunityType.EVENTS &&
        opportunity.type !== OpportunityType.EVENTS
      ) {
        if (!request.body.event?.date || !request.body.event?.time) {
          throw new BadRequestError(
            'Event date and time are required when changing opportunity type to "events".',
          );
        }
      }

      let linkedAgent: Agent | null = null;
      if (agentLinkId !== undefined) {
        linkedAgent = await fastify.db.agentRepository.findOne({
          where: { id: agentLinkId },
        });
        if (!linkedAgent) {
          throw new NotFoundError("The selected NGO could not be found.");
        }
      }
      const effectiveAgentId = agentLinkId ?? opportunity.agentId;

      if (contactLinkId !== undefined) {
        const agentContactMembership =
          await fastify.db.agentPersonRepository.findOneBy({
            agentId: effectiveAgentId,
            personId: contactLinkId,
            status: AgentMembershipStatus.ACTIVE,
          });
        if (!agentContactMembership) {
          throw new NotFoundError(
            `Contact (personId:${contactLinkId}) has no active membership at this opportunity's agent.`,
          );
        }
      }

      const ownAddress = request.body.address
        ? await parseOpportunityAddress(request.body.address)
        : undefined;

      const snapshotRelations = [
        "agent",
        "address",
        "accompanying",
        "onetimer",
        "deal.dealLanguage",
        "deal.dealActivity",
        "deal.dealSkill",
        "deal.dealDistrict",
        "deal.dealTimeslot",
      ];
      const takeSnapshot = () =>
        getEntitySnapshot(Opportunity, id, snapshotRelations, ["searchStatus"]);
      const snapshotBefore =
        role === UserRole.AGENT && effectiveAgentId
          ? await takeSnapshot()
          : null;
      const takeDetailsSnapshot = () =>
        getEntitySnapshot(
          Opportunity,
          id,
          snapshotRelations.filter((relation) => relation !== "agent"),
          [
            "status",
            "statusMatch",
            "agentId",
            "contactPersonId",
            "searchStatus",
          ],
        );
      const detailsBefore = await takeDetailsSnapshot();

      const nextContactPersonId =
        contactLinkId !== undefined
          ? contactLinkId
          : agentLinkId !== undefined
            ? request.authUser?.role === UserRole.AGENT
              ? (request.authUser.personId ?? null)
              : null
            : opportunity.contactPersonId;
      const changes: OpportunityChange[] = [];
      if (
        opportunityObj?.status !== undefined &&
        opportunityObj.status !== opportunity.status
      ) {
        changes.push({
          type: "status-changed",
          detail: engagementChangeDetail(
            opportunity.status,
            opportunityObj.status,
          ),
        });
      }
      if (agentLinkId !== undefined && agentLinkId !== opportunity.agentId) {
        const previousAgent = opportunity.agentId
          ? await fastify.db.agentRepository.findOne({
              select: { id: true, title: true },
              where: { id: opportunity.agentId },
            })
          : null;
        const agentLabel = (agent: Agent | null) =>
          agent ? `${agent.title} (id:${agent.id})` : "none";
        changes.push({
          type: "ngo-changed",
          detail: opportunityChangeDetail.ngo(
            agentLabel(previousAgent),
            agentLabel(linkedAgent),
          ),
        });
      }
      if (
        (nextContactPersonId ?? null) !== (opportunity.contactPersonId ?? null)
      ) {
        changes.push({
          type: "contact-changed",
          detail: opportunityChangeDetail.contact,
        });
      }
      let translatedEdits = 0;

      try {
        translatedEdits = await dataSource.manager.transaction(
          async (manager) => {
            let written = 0;
            if (request.body.originalLanguage) {
              await fastify.translation.setOriginalLanguage(
                manager,
                EntityTableName.OPPORTUNITY,
                id,
                request.body.originalLanguage,
              );
              ({ originalLanguageId: opportunity.originalLanguageId } =
                await manager.findOneByOrFail(Opportunity, { id }));
            }
            if (opportunityObj) {
              written = await divertTranslatedEdits(
                manager,
                opportunity,
                opportunityObj,
                submitted,
                effectiveType,
                editLanguage(request.query),
              );
              assertOpportunityTextLengths(opportunityObj, opportunity);
              const success = await patchEntity(
                Opportunity,
                opportunityObj,
                opportunity.id,
                manager,
              );
              if (!success) {
                throw new Error("Patching opportunity failed.");
              }
              await queueOpportunityTranslation(manager, {
                id: opportunity.id,
                originalLanguageId: opportunity.originalLanguageId,
                type: effectiveType,
                title: opportunityObj.title ?? opportunity.title,
                info:
                  opportunityObj.info !== undefined
                    ? opportunityObj.info
                    : opportunity.info,
              });

              if (
                effectiveAgentId &&
                opportunityObj.status &&
                impliesAgentSearching(opportunityObj.status)
              ) {
                await setAgentSearching(effectiveAgentId, manager);
              }
            }

            if (agentLinkId !== undefined) {
              const contactReset: Partial<Opportunity> =
                contactLinkId !== undefined
                  ? {}
                  : {
                      contactPersonId:
                        request.authUser?.role === UserRole.AGENT
                          ? (request.authUser.personId ?? null)
                          : null,
                    };
              const success = await patchEntity(
                Opportunity,
                {
                  agentId: agentLinkId,
                  ...contactReset,
                } as Partial<Opportunity>,
                opportunity.id,
                manager,
              );
              if (!success) {
                throw new BadRequestError(
                  "Relinking opportunity agent failed.",
                );
              }
            } else if (agent) {
              const success = await patchEntity(
                Agent,
                agent,
                opportunity.agentId,
                manager,
              );
              if (!success) {
                throw new Error(
                  "Patching agent failed while patching opportunity.",
                );
              }
            }

            if (contactLinkId !== undefined) {
              const success = await patchEntity(
                Opportunity,
                { contactPersonId: contactLinkId } as Partial<Opportunity>,
                opportunity.id,
                manager,
              );
              if (!success) {
                throw new BadRequestError(
                  "Relinking opportunity contact failed.",
                );
              }
            }

            if (ownAddress) {
              await upsertOwnAddress(manager, opportunity, ownAddress);
            } else if (
              request.body.address === null ||
              effectiveType === OpportunityType.ACCOMPANYING
            ) {
              await removeOwnAddress(manager, opportunity);
            }
            await logOpportunityChanges(
              manager,
              opportunity.id,
              changes,
              request.authUser?.id,
            );
            return written;
          },
        );

        if (accompanying && effectiveType === OpportunityType.ACCOMPANYING) {
          const appointmentPostcodeValue =
            request.body.accompanyingDetails?.appointmentPostcode;
          if (appointmentPostcodeValue !== undefined) {
            const postcode = await getPostcode(appointmentPostcodeValue);
            if (!postcode) {
              throw new BadRequestError(
                `Postcode "${appointmentPostcodeValue}" not found.`,
              );
            }
            accompanying.postcodeId = postcode.id;
          }

          if (opportunity.accompanyingId) {
            const accompanyingId = opportunity.accompanyingId;
            const success = await dataSource.manager.transaction(
              async (manager) => {
                const patched = await patchEntity(
                  Accompanying,
                  accompanying,
                  accompanyingId,
                  manager,
                );
                if (
                  patched &&
                  (accompanying.postcodeId || switchedToAccompanying)
                ) {
                  await syncAppointmentDistrict(manager, opportunity.id);
                }
                return patched;
              },
            );
            if (!success) {
              throw new BadRequestError(
                "Patching accompanying failed while patching opportunity.",
              );
            }
          } else if (
            request.body.opportunity_type === OpportunityType.ACCOMPANYING
          ) {
            const newAccompanying = Object.assign(
              new Accompanying(),
              accompanying,
            );
            try {
              await fastify.db.accompanyingRepository.manager.transaction(
                async (manager) => {
                  await manager.save(Accompanying, newAccompanying);
                  await manager.update(Opportunity, opportunity.id, {
                    accompanyingId: newAccompanying.id,
                  });
                  await syncAppointmentDistrict(manager, opportunity.id);
                },
              );
            } catch {
              throw new BadRequestError("Saving new accompanying failed");
            }
          }
        } else if (switchedToAccompanying && opportunity.accompanyingId) {
          // switched to accompanying, reusing the existing appointment
          await syncAppointmentDistrict(dataSource.manager, opportunity.id);
        }

        const resolvedOnetimerDate =
          effectiveType === OpportunityType.EVENTS
            ? request.body.event?.date && request.body.event?.time
              ? getDateObj(request.body.event.date, request.body.event.time)
              : undefined
            : effectiveType === OpportunityType.ACCOMPANYING
              ? onetimerDate
              : undefined;

        if (resolvedOnetimerDate) {
          await dataSource.manager.transaction(async (manager) => {
            const onetimer = await upsertOnetimer(
              opportunity.onetimerId,
              resolvedOnetimerDate,
              manager,
            );
            if (!opportunity.onetimerId) {
              await patchEntity(
                Opportunity,
                { onetimerId: onetimer.id } as Partial<Opportunity>,
                opportunity.id,
                manager,
              );
              opportunity.onetimerId = onetimer.id;
            }
            // a schedule in the body replaces the deal's timeslots below
            if (effectiveType === OpportunityType.EVENTS && !schedule) {
              await syncOnetimeTimeslot(dealId, resolvedOnetimerDate, manager);
            }
          });
        }

        if (
          effectiveType === OpportunityType.REGULAR &&
          opportunity.type !== OpportunityType.REGULAR &&
          (opportunity.accompanyingId || opportunity.onetimerId)
        ) {
          await dataSource.manager.transaction((manager) =>
            clearStaleAccompanying(manager, opportunity, {
              alsoClearOnetimer: true,
              keepDistrict: !!ownAddress,
            }),
          );
        }

        if (
          effectiveType === OpportunityType.EVENTS &&
          opportunity.type !== OpportunityType.EVENTS &&
          opportunity.accompanyingId
        ) {
          await dataSource.manager.transaction((manager) =>
            clearStaleAccompanying(manager, opportunity, {
              alsoClearOnetimer: false,
              keepDistrict: !!ownAddress,
            }),
          );
        }

        if (request.body.opportunity_type === OpportunityType.ACCOMPANYING) {
          await updateOptionList(dealId, DealTimeslot, []);
        }

        if (schedule) {
          const success = await updateOptionList(
            dealId,
            DealTimeslot,
            await Promise.all(
              schedule.map((scheduleObject) => {
                if (scheduleObject.id) {
                  return { id: scheduleObject.id };
                }
                return getOrCreateTimeslot(scheduleObject);
              }),
            ),
          );
          if (!success) {
            throw new BadRequestError(
              `Availability for volunteer (id=${id}) not updated.`,
            );
          }
        }

        if (languages) {
          const success = await updateOptionList(
            dealId,
            DealLanguage,
            languages,
          );
          if (!success) {
            throw new BadRequestError(
              `Languages for opportunity (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (activities) {
          const success = await updateOptionList(
            dealId,
            DealActivity,
            activities,
          );
          if (!success) {
            throw new BadRequestError(
              `Activities for opportunity (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (skills) {
          const success = await updateOptionList(dealId, DealSkill, skills);
          if (!success) {
            throw new BadRequestError(
              `Skills for opportunity (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (
          translatedEdits > 0 ||
          detailsBefore !== (await takeDetailsSnapshot())
        ) {
          await logOpportunityChanges(
            dataSource.manager,
            opportunity.id,
            [
              {
                type: "details-changed",
                detail: opportunityChangeDetail.details,
              },
            ],
            request.authUser?.id,
          );
        }
      } finally {
        if (snapshotBefore !== null && effectiveAgentId) {
          await alertOnChange(
            async () =>
              translatedEdits > 0 || snapshotBefore !== (await takeSnapshot()),
            async () => {
              const editingAgent =
                linkedAgent ??
                (await fastify.db.agentRepository.findOneBy({
                  id: effectiveAgentId,
                }));
              fastify.notify.arrival(
                getAgentOpportunityEditNotificationText(
                  opportunityObj?.title ?? opportunity.title,
                  opportunity.id,
                  editingAgent?.title ?? `id:${effectiveAgentId}`,
                  effectiveAgentId !== opportunity.agentId,
                ),
              );
            },
          );
        }
      }

      return reply.status(204).send();
    },
  );

  fastify.delete<{ Params: ParamsId; Reply: ReplyMessage }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: responseSchema(""),
      },
    },
    async (request, reply) => {
      const groupScope = await assertCoordinatorOrGroupCoordinator(request);
      const { id } = request.params;
      const opportunityRepository = fastify.db.opportunityRepository;
      const opportunity = await opportunityRepository.findOne({
        where: { id },
        relations: { agent: true },
        select: {
          id: true,
          agentId: true,
          dealId: true,
          accompanyingId: true,
          onetimerId: true,
          addressId: true,
          agent: { id: true, engagementStatus: true },
        },
      });

      if (!opportunity) {
        throw new NotFoundError(`Opportunity (id:${id}) not found.`);
      }
      if (groupScope !== null) {
        if (!isAgentInGroup(groupScope, opportunity.agentId)) {
          if (
            opportunity.agentId !== null &&
            opportunity.agentId !== undefined &&
            groupScope.ownAgentIds.includes(opportunity.agentId)
          ) {
            throw new UnauthorizedError("Permission denied");
          }
          throw new NotFoundError(`Opportunity (id:${id}) not found.`);
        }
        if (!isAgentAdminInGroupScope(groupScope, opportunity.agentId)) {
          throw new UnauthorizedError("Permission denied");
        }
        if (isInactive(opportunity.agent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
      }

      const { dealId, accompanyingId, onetimerId, addressId } = opportunity;

      const links = await fastify.db.opportunityVolunteerRepository.find({
        where: { opportunityId: id },
      });
      const linkedVolunteerIds = links.map((ov) => ov.volunteerId);

      await dataSource.manager.transaction(async (manager) => {
        await manager.delete(Comment, {
          entityType: EntityTableName.OPPORTUNITY,
          entityId: id,
        });
        await manager.delete(Opportunity, { id });
        if (dealId) {
          await manager.delete(Deal, { id: dealId });
        }
        if (accompanyingId) {
          await manager.delete(Accompanying, { id: accompanyingId });
        }
        if (onetimerId) {
          await manager.delete(Onetimer, { id: onetimerId });
        }
        if (addressId) {
          await manager.delete(Address, { id: addressId });
        }
        // The cascade bypasses OpportunityVolunteerSubscriber, so the linked
        // volunteers' activity log and engagement are updated here.
        for (const link of links) {
          await syncEngagementForMatchChange(
            manager,
            link.volunteerId,
            link.status,
            undefined,
          );
          await logMatchChangeSafely(manager, {
            volunteerId: link.volunteerId,
            opportunityId: id,
            from: link.status,
            actorUserId: request.authUser?.id,
            title: opportunity.title,
            skipOpportunityLog: true,
          });
        }
      });

      await Promise.all(
        linkedVolunteerIds.map((vId) => updateVolunteerMatching(vId)),
      );

      return reply.status(200).send({
        message: `Opportunity (id:${id}) deleted.`,
      });
    },
  );
}
