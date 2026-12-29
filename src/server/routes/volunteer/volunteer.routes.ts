import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ApiVolunteerGet,
  ApiVolunteerGetList,
  Lang,
  QueryParamsKeys,
  SortOrder,
  UserRole,
  VolunteerPatchBodyData,
} from "need4deed-sdk";
import { EntityManager, FindOptionsOrder, In } from "typeorm";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import DealActivity from "../../../data/entity/m2m/deal-activity";
import DealDistrict from "../../../data/entity/m2m/deal-district";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import DealSkill from "../../../data/entity/m2m/deal-skill";
import DealTimeslot from "../../../data/entity/m2m/deal-timeslot";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { updateOpportunityMatching } from "../../../data/utils";
import logger from "../../../logger";
import { volunteerListSerializer } from "../../../services";
import {
  idParamSchema,
  langQuerySchema,
  responseErrors,
  responseSchema,
  volunteerListQuerySchema,
} from "../../schema";
import {
  ParamsId,
  QuerystringVolunteerGetList,
  ReplyMessage,
  RoutePrefix,
} from "../../types";
import {
  alertOnChange,
  andIntoWhere,
  assertCommuteFilterAccess,
  assertCoordinatorOrGroupCoordinator,
  buildEraseSummaryMessage,
  createAddress,
  erasePersonPii,
  ErasePersonPiiSummary,
  fetchVolunteerById,
  findAvailabilityDealIds,
  getEntitySnapshot,
  getLanguageCode,
  getOrCreateTimeslot,
  getSkipTake,
  getVolunteerPatchData,
  getVolunteerSelfEditNotificationText,
  getVolunteerWhere,
  isAgentAdminInGroupScope,
  isInactive,
  isStaffRole,
  normalizeVolunteerStatusFilter,
  patchEntity,
  patchOrReplaceAddress,
  resolveAddressPostcode,
  resolveCommuteFilter,
  updateOptionList,
  volunteerCommuteIdWhere,
} from "../../utils";
import {
  hasActivePastMatch,
  lockCallerAgentAccess,
  resolveAgentVolunteerAccess,
} from "../../utils/data/agent-volunteer-access";
import { resolveCommentReadScope } from "../../utils/data/comment-read-scope";
import { deleteVolunteerNotes } from "../../utils/data/delete-volunteer-notes";
import { engagementChangeDetail } from "../../utils/data/engagement-change-detail";
import { assertVolunteerNotErased } from "../../utils/data/is-volunteer-deactivated";
import { getNeed4deedAgentId } from "../../utils/data/need4deed-agent";
import { findVolunteerIdsActiveFromOnetimer } from "../../utils/data/onetimer-active-period";
import { changeVolunteerLeadFrom } from "../../utils/data/volunteer-lead-from";
import { volunteerListRelations } from "../../utils/data/volunteer-list";
import { maskPii } from "../../utils/pii/mask";
import {
  resetCallerMask,
  resolveCallerMask,
} from "../../utils/pii/pre-serialization";
import {
  applyStaffVolunteerScope,
  isHiddenFromStaff,
  isNgoOwnedVolunteer,
  isVolunteerVisibleToCaller,
  resolveStaffVolunteerScope,
  resolveVolunteerVisibility,
} from "../../utils/pii/volunteer-visibility";
import { volunteerDistrictRoutes } from "../district-map.routes";
import volunteerAppreciationRoutes from "./appreciation.routes";
import volunteerAuditLogRoutes from "./audit-log.routes";
import volunteerCommunicationRoutes from "./communication.routes";
import volunteerCommuteRoutes from "./commute.routes";
import volunteerDocRoutes from "./doc.routes";
import volunteerEmailRoutes from "./email.routes";
import volunteerEventsRoutes from "./events.routes";
import volunteerLegacyRoutes from "./legacy.routes";
import volunteerLinkedAgentRoutes from "./linked-agent.routes";
import volunteerOpportunityVolunteerRoutes from "./opportunity-volunteer.routes";
import volunteerRegisterRoutes from "./register.routes";
import volunteerSuggestionRequestRoutes from "./suggestion-request.routes";
import volunteerOpportunityRoutes from "./volunteer-opportunity.routes";
import volunteerRecommendedOpportunityRoutes from "./volunteer-recommended-opportunity.routes";

function isAdminOwnerChange(request: FastifyRequest): boolean {
  const body = request.body as Record<string, unknown> | undefined;
  return (
    request.method === "PATCH" &&
    request.routeOptions.url === `${RoutePrefix.VOLUNTEER}/:id` &&
    request.authUser?.role === UserRole.ADMIN &&
    !!body &&
    Object.keys(body).length === 1 &&
    "ownerAgentId" in body
  );
}

function allowsPastMatchVisibility(request: FastifyRequest): boolean {
  return Boolean(request.routeOptions.config?.allowPastMatchVisibility);
}

export default async function volunteerRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  const relations = [
    "person",
    "person.address.postcode",
    "deal",
    "deal.postcode",
    "deal.dealActivity.activity",
    "deal.dealSkill.skill",
    "deal.dealLanguage.language",
    "deal.dealTimeslot.timeslot",
    "deal.dealDistrict.district",
  ];

  fastify.addHook("onRequest", fastify.authenticate());
  fastify.addHook("preHandler", async (request) => {
    const { id } = (request.params ?? {}) as { id?: string };
    if (
      id !== undefined &&
      Number.isInteger(Number(id)) &&
      !isAdminOwnerChange(request)
    ) {
      const volunteerId = Number(id);
      if (
        !(await isVolunteerVisibleToCaller(request, volunteerId)) &&
        !(
          allowsPastMatchVisibility(request) &&
          (await hasActivePastMatch(request, volunteerId))
        )
      ) {
        throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
      }
    }
  });

  fastify.register(volunteerDistrictRoutes);

  await fastify.register(volunteerOpportunityRoutes, {
    prefix: RoutePrefix.OPPORTUNITY,
  });

  await fastify.register(volunteerDocRoutes, {
    prefix: `/:id${RoutePrefix.DOC}`,
  });

  await fastify.register(volunteerRecommendedOpportunityRoutes, {
    prefix: `/:id${RoutePrefix.RECOMMENDED_OPPORTUNITIES}`,
  });

  await fastify.register(volunteerCommuteRoutes, {
    prefix: `/:id${RoutePrefix.COMMUTE}`,
  });

  await fastify.register(volunteerCommunicationRoutes, {
    prefix: `/:id${RoutePrefix.COMMUNICATION}`,
  });
  await fastify.register(volunteerEmailRoutes, {
    prefix: `/:id${RoutePrefix.EMAIL}`,
  });

  await fastify.register(volunteerAppreciationRoutes, {
    prefix: `/:id${RoutePrefix.APPRECIATION}`,
  });

  await fastify.register(volunteerSuggestionRequestRoutes, {
    prefix: `/:id${RoutePrefix.SUGGESTION_REQUEST}`,
  });

  await fastify.register(volunteerAuditLogRoutes, {
    prefix: `/:id${RoutePrefix.ACTIVITY_LOG}`,
  });

  await fastify.register(volunteerEventsRoutes, {
    prefix: `/:id${RoutePrefix.EVENTS}`,
  });

  await fastify.register(volunteerOpportunityVolunteerRoutes, {
    prefix: `/:id${RoutePrefix.OPPORTUNITY_LINKED}`,
  });

  await fastify.register(volunteerLinkedAgentRoutes, {
    prefix: `/:id${RoutePrefix.LINKED_AGENT}`,
  });
  await fastify.register(volunteerLegacyRoutes, {
    prefix: `${RoutePrefix.LEGACY}`,
  });

  await fastify.register(volunteerRegisterRoutes, {
    prefix: RoutePrefix.REGISTER,
  });

  fastify.get<{
    Params: { id: string };
    Querystring: {
      language: string;
    };
    Reply: {
      message: string;
      data?: ApiVolunteerGet;
    };
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        response: responseSchema("volunteer-api-id#"),
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);
      if (isNaN(id)) {
        throw new BadRequestError(`${request.params.id} is not a valid id.`);
      }

      const isoCode = getLanguageCode(request.query.language) || Lang.DE;

      const data = await fetchVolunteerById(
        id,
        isoCode,
        relations,
        await resolveVolunteerVisibility(request),
        await resolveCommentReadScope(request),
        isStaffRole(request.authUser?.role),
      );
      if (!data) {
        throw new NotFoundError(`Volunteer (id:${id}) not found.`);
      }
      return reply.status(200).send({
        message: `Volunteer (id=${id}).`,
        data,
      });
    },
  );

  fastify.get<{
    Querystring: QuerystringVolunteerGetList;
    Reply: {
      message: string;
      count?: number;
      data?: Array<ApiVolunteerGetList>;
    };
  }>(
    "/",
    {
      schema: {
        querystring: volunteerListQuerySchema,
        response: responseSchema("volunteer-api#", true),
      },
    },
    async (request, reply) => {
      const { page, limit, sortOrder, listType } = request.query;
      const filter = request.query.filter
        ? {
            ...request.query.filter,
            engagement: normalizeVolunteerStatusFilter(
              request.query.filter.engagement,
            ),
            match: normalizeVolunteerStatusFilter(request.query.filter.match),
          }
        : undefined;
      assertCommuteFilterAccess(filter, request.authUser?.role);
      const [skip, take] = getSkipTake({ page, limit });

      const [visibility, availabilityDealIds, commute, need4deedAgentId] =
        await Promise.all([
          resolveVolunteerVisibility(request),
          findAvailabilityDealIds(filter?.availability),
          resolveCommuteFilter(filter, QueryParamsKeys.COMMUTE_OPPORTUNITY_ID),
          getNeed4deedAgentId(request),
        ]);
      const where = getVolunteerWhere(
        filter,
        visibility,
        availabilityDealIds,
        need4deedAgentId,
      );
      await applyStaffVolunteerScope(request, where);
      if (commute) {
        andIntoWhere(where, "id", volunteerCommuteIdWhere(commute));
      }
      const order: FindOptionsOrder<Volunteer> = {
        id: sortOrder === SortOrder.OldToNew ? "ASC" : "DESC",
      };

      const volunteerRepository = fastify.db.volunteerRepository;

      const [idRows, count] = await volunteerRepository.findAndCount({
        where,
        select: { id: true },
        skip,
        take,
        order,
      });
      const ids = idRows.map((v) => v.id);

      const [volunteers, activeFromOnetimer] = await Promise.all([
        ids.length
          ? volunteerRepository.find({
              where: { id: In(ids) },
              relations: volunteerListRelations(listType ?? "card"),
              relationLoadStrategy: "query",
              order,
            })
          : [],
        findVolunteerIdsActiveFromOnetimer(volunteerRepository.manager, ids),
      ]);

      if (visibility) {
        maskPii(volunteers, visibility);
      }
      const data = volunteers
        .map(volunteerListSerializer)
        .filter(Boolean)
        .map((volunteer) => ({
          ...volunteer,
          activeFromOnetimer: activeFromOnetimer.has(volunteer.id),
        }));

      reply.status(200).send({
        message: `Volunteers page ${request.query.page}`,
        count,
        data,
      });
    },
  );

  fastify.patch<{
    Params: { id: string };
    Querystring: {
      language: string;
    };
    Body: VolunteerPatchBodyData;
    Reply: {
      message: string;
      data?: ApiVolunteerGet;
    };
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        body: { $ref: "volunteer-api-id-part#" },
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "volunteer-api-id#" },
            },
            required: ["message"],
          },
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);
      if (isNaN(id)) {
        throw new BadRequestError(`${request.params.id}: is not a valid id.`);
      }

      const volunteerRepository = fastify.db.volunteerRepository;
      const volunteer = await volunteerRepository.findOne({
        where: { id },
      });
      if (!volunteer) {
        throw new NotFoundError(`Volunteer (id=${id}) not found.`);
      }
      const dealId = volunteer.dealId;

      const role = request.authUser?.role;
      const isSelf =
        role === UserRole.VOLUNTEER &&
        request.authUser?.personId !== undefined &&
        request.authUser?.personId !== null &&
        request.authUser.personId === volunteer.personId;
      const canManageAsAgent =
        role === UserRole.AGENT &&
        (await resolveAgentVolunteerAccess(request, id, volunteer))
          .canManageVolunteer;
      if (!isStaffRole(role) && !canManageAsAgent && !isSelf) {
        throw new UnauthorizedError();
      }
      await assertVolunteerNotErased(volunteerRepository.manager, id);
      const { leadFromChanges } = request.body;
      if (leadFromChanges?.length && !isStaffRole(role)) {
        throw new UnauthorizedError();
      }

      const {
        volunteerData: patchedVolunteerData,
        personData: patchedPersonData,
        addressData: patchedAddressData,
        postcodeData,
        languages,
        availability,
        activities,
        skills,
        locations,
      } = getVolunteerPatchData(request.body, ["dateReturn"]);

      const SELF_EDITABLE_VOLUNTEER_FIELDS = new Set<keyof Volunteer>([
        "infoAbout",
        "infoExperience",
        "statusCGC",
        "statusVaccination",
        "statusCGCApplicationDate",
        "statusCGCDate",
        "statusVaccinationDate",
        "preferredCommunicationType",
      ]);
      let volunteerData = patchedVolunteerData;
      if (isSelf && patchedVolunteerData) {
        const filtered = Object.fromEntries(
          Object.entries(patchedVolunteerData).filter(([key]) =>
            SELF_EDITABLE_VOLUNTEER_FIELDS.has(key as keyof Volunteer),
          ),
        ) as typeof patchedVolunteerData;
        volunteerData = Object.keys(filtered).length ? filtered : undefined;
      }

      const { ownerAgentId } = request.body;
      let ownerChange: Partial<VolunteerAuditLog> | undefined;
      if (
        ownerAgentId !== undefined &&
        ownerAgentId !== volunteer.ownerAgentId
      ) {
        if (role !== UserRole.ADMIN) {
          throw new UnauthorizedError();
        }
        const owners = await fastify.db.agentRepository.find({
          select: { id: true, title: true },
          where: {
            id: In(
              [volunteer.ownerAgentId, ownerAgentId].filter(
                (agentId) => agentId !== null,
              ),
            ),
          },
        });
        if (
          ownerAgentId !== null &&
          !owners.some((agent) => agent.id === ownerAgentId)
        ) {
          throw new BadRequestError(`Agent (id:${ownerAgentId}) not found.`);
        }
        const ownerLabel = (agentId: number | null) => {
          const agent = owners.find((owner) => owner.id === agentId);
          return agent ? `${agent.title} (id:${agent.id})` : "need4deed";
        };
        volunteerData = { ...volunteerData, ownerAgentId };
        ownerChange = {
          type: "owner_changed",
          detail: `Owner changed from ${ownerLabel(volunteer.ownerAgentId)} to ${ownerLabel(ownerAgentId)}.`,
        };
      }

      const staffScope = await resolveStaffVolunteerScope(request);
      if (
        staffScope &&
        !ownerChange &&
        isHiddenFromStaff(volunteer, staffScope)
      ) {
        throw new NotFoundError(`Volunteer (id:${id}) not found.`);
      }

      const personData = patchedPersonData
        ? { ...patchedPersonData, id: volunteer.personId }
        : undefined;
      const ownPerson = await fastify.db.personRepository.findOne({
        where: { id: volunteer.personId },
        relations: ["address"],
      });

      const addressFields = Object.fromEntries(
        Object.entries(patchedAddressData ?? {}).filter(
          ([key, value]) => key !== "id" && value !== "",
        ),
      ) as Partial<Address>;
      const sendsPostcode = Boolean(postcodeData?.id || postcodeData?.value);
      let addressData: Partial<Address> | undefined;
      let resolvedPostcode: Partial<Postcode> | undefined;
      if (Object.keys(addressFields).length || sendsPostcode) {
        if (sendsPostcode) {
          if (postcodeData?.id) {
            const postcode = await fastify.db.postcodeRepository.findOneBy({
              id: postcodeData.id,
            });
            if (!postcode) {
              throw new BadRequestError("Address not saved: unknown postcode.");
            }
            resolvedPostcode = { id: postcode.id };
          } else {
            resolvedPostcode = await resolveAddressPostcode(
              postcodeData!.value!,
            );
          }
        }
        if (!ownPerson?.addressId && !resolvedPostcode) {
          throw new BadRequestError(
            "Address not saved: a postcode is required.",
          );
        }
        addressData = {
          ...addressFields,
          id: ownPerson?.addressId ?? undefined,
        };
      }

      const snapshotRelations = [
        "person.address",
        "deal.dealLanguage",
        "deal.dealTimeslot",
        "deal.dealActivity",
        "deal.dealSkill",
        "deal.dealDistrict",
      ];
      const takeSnapshot = (manager: EntityManager) =>
        getEntitySnapshot(Volunteer, id, snapshotRelations, [], manager);

      const auditLogEntries: Partial<VolunteerAuditLog>[] = ownerChange
        ? [ownerChange]
        : [];
      if (
        volunteerData?.statusEngagement !== undefined &&
        volunteerData.statusEngagement !== volunteer.statusEngagement
      ) {
        auditLogEntries.push({
          type: "availability_changed",
          detail: engagementChangeDetail(
            volunteer.statusEngagement,
            volunteerData.statusEngagement,
          ),
        });
      }
      const hasContactChange = (
        person: Person | null,
        address: Address | null,
      ) =>
        (personData !== undefined &&
          Object.entries(personData).some(
            ([key, value]) =>
              key !== "id" && person?.[key as keyof Person] !== value,
          )) ||
        (addressData !== undefined &&
          (Object.entries(addressData).some(
            ([key, value]) =>
              key !== "id" && address?.[key as keyof Address] !== value,
          ) ||
            (resolvedPostcode !== undefined &&
              resolvedPostcode.id !== address?.postcodeId)));

      const applyProfilePatch = async (manager: EntityManager) => {
        // agent/group rows before the volunteer row: the agent and group delete paths lock in that order
        let ownerAgent: Agent | null = null;
        if (canManageAsAgent) {
          await lockCallerAgentAccess(manager, request.authUser!.personId!);
          if (volunteer.ownerAgentId !== null) {
            ownerAgent = await manager.findOne(Agent, {
              select: { id: true, engagementStatus: true },
              where: { id: volunteer.ownerAgentId },
              lock: { mode: "pessimistic_read" },
            });
          }
        }
        // a concurrent DELETE erases the person's PII; patching after it would write it back
        const locked = await manager.findOne(Volunteer, {
          select: {
            id: true,
            ownerAgentId: true,
            statusEngagement: true,
            personId: true,
          },
          where: { id },
          lock: { mode: "pessimistic_write" },
        });
        if (!locked) {
          throw new NotFoundError(`Volunteer (id=${id}) not found.`);
        }
        await assertVolunteerNotErased(manager, id);
        const writesPerson = Boolean(personData || addressData);
        const lockedPerson =
          writesPerson || isSelf
            ? await manager.findOne(Person, {
                where: { id: volunteer.personId },
                ...(writesPerson
                  ? { lock: { mode: "pessimistic_write" as const } }
                  : {}),
              })
            : null;
        if (
          locked.ownerAgentId !== volunteer.ownerAgentId ||
          (addressData &&
            (lockedPerson?.addressId ?? null) !==
              (ownPerson?.addressId ?? null)) ||
          (volunteerData?.statusEngagement !== undefined &&
            locked.statusEngagement !== volunteer.statusEngagement) ||
          locked.personId !== volunteer.personId
        ) {
          throw new ConflictError(
            `volunteer ${id}`,
            `Volunteer (id=${id}) changed while saving; reload and retry.`,
          );
        }
        if (canManageAsAgent) {
          if (ownerAgent && isInactive(ownerAgent)) {
            throw new UnauthorizedError("This NGO is inactive.");
          }
          const access = await resolveAgentVolunteerAccess(
            request,
            id,
            locked,
            manager,
          );
          if (!access.canManageVolunteer) {
            throw new UnauthorizedError();
          }
        }
        const lockedAddress =
          addressData && lockedPerson?.addressId
            ? await manager.findOne(Address, {
                where: { id: lockedPerson.addressId },
                lock: { mode: "pessimistic_write" },
              })
            : null;
        if (writesPerson && hasContactChange(lockedPerson, lockedAddress)) {
          auditLogEntries.push({
            type: "contact_details_changed",
            detail: "Contact details updated.",
          });
        }
        const savepointSnapshot = async () => {
          try {
            return await manager.transaction((savepoint) =>
              takeSnapshot(savepoint),
            );
          } catch (error) {
            logger.error(`Self-edit snapshot failed: ${error}`);
            return null;
          }
        };
        const snapshotBefore = isSelf ? await savepointSnapshot() : null;
        if (leadFromChanges?.length) {
          await changeVolunteerLeadFrom(
            id,
            request.authUser!.id,
            leadFromChanges,
            manager,
          );
        }
        if (volunteerData) {
          const success = await patchEntity(
            Volunteer,
            volunteerData,
            id,
            manager,
          );
          if (!success) {
            throw new BadRequestError(`Volunteer (id=${id}) not updated.`);
          }
        }

        if (personData) {
          const success = await patchEntity(
            Person,
            personData,
            undefined,
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Person (id=${personData.id}) not updated.`,
            );
          }
        }

        if (addressData?.id) {
          const success = await patchOrReplaceAddress(
            { entity: Person, id: volunteer.personId },
            addressData as Partial<Address> & { id: number },
            resolvedPostcode ?? {},
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Address (id=${addressData.id}) not updated.`,
            );
          }
        } else if (addressData) {
          const { id: _id, ...newAddress } = addressData;
          const address = await createAddress(
            newAddress,
            resolvedPostcode ?? {},
            manager,
          );
          if (!address) {
            throw new BadRequestError("Address not saved: unknown postcode.");
          }
          await manager
            .getRepository(Person)
            .update({ id: volunteer.personId }, { addressId: address.id });
        }

        if (resolvedPostcode?.id) {
          await manager
            .getRepository(Deal)
            .update({ id: dealId }, { postcodeId: resolvedPostcode.id });
        }

        if (languages) {
          const success = await updateOptionList(
            dealId,
            DealLanguage,
            languages,
            "deal",
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Languages for volunteer (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (availability) {
          const success = await updateOptionList(
            dealId,
            DealTimeslot,
            await Promise.all(
              availability.map((availabilityObject) => {
                if (availabilityObject.id) {
                  return { id: availabilityObject.id };
                }
                return getOrCreateTimeslot(availabilityObject, manager);
              }),
            ),
            "deal",
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Availability for volunteer (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (activities) {
          const success = await updateOptionList(
            dealId,
            DealActivity,
            activities,
            "deal",
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Activities for volunteer (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (skills) {
          const success = await updateOptionList(
            dealId,
            DealSkill,
            skills,
            "deal",
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Skills for volunteer (deal_id:${dealId}) not updated.`,
            );
          }
        }

        if (locations) {
          const success = await updateOptionList(
            dealId,
            DealDistrict,
            locations,
            "deal",
            manager,
          );
          if (!success) {
            throw new BadRequestError(
              `Locations for volunteer (deal_id:${dealId}) not updated.`,
            );
          }
        }
        if (auditLogEntries.length) {
          const occurredAt = new Date();
          await manager.save(
            auditLogEntries.map(
              (entry) =>
                new VolunteerAuditLog({
                  ...entry,
                  volunteerId: id,
                  actorUserId: request.authUser?.id,
                  occurredAt,
                }),
            ),
          );
        }
        if (snapshotBefore === null) {
          return null;
        }
        const snapshotAfter = await savepointSnapshot();
        return {
          changed: snapshotAfter !== null && snapshotAfter !== snapshotBefore,
          person: lockedPerson,
        };
      };

      const selfEdit = await dataSource.transaction(applyProfilePatch);
      if (selfEdit) {
        await alertOnChange(
          async () => selfEdit.changed,
          async () => {
            if (
              await isNgoOwnedVolunteer(
                volunteerRepository.manager,
                volunteer.ownerAgentId,
              )
            ) {
              return;
            }
            const editedName = Object.assign(
              new Person(),
              selfEdit.person,
              personData,
            ).name;
            fastify.notify.arrival(
              getVolunteerSelfEditNotificationText(editedName, id),
            );
          },
        );
      }

      if (
        staffScope &&
        isHiddenFromStaff(
          {
            ownerAgentId: ownerChange
              ? (ownerAgentId ?? null)
              : volunteer.ownerAgentId,
          },
          staffScope,
        )
      ) {
        return reply
          .status(200)
          .send({ message: `Volunteer (id=${id}) patched.` });
      }

      const isoCode = getLanguageCode(request.query.language) || Lang.DE;
      resetCallerMask(request);

      const data = await fetchVolunteerById(
        id,
        isoCode,
        relations,
        await resolveCallerMask(request),
        await resolveCommentReadScope(request),
        isStaffRole(role),
      );
      if (!data) {
        logger.warn(`Volunteer (id=${id}) re-read empty after patch`);
      }
      return reply.status(200).send({
        message: `Volunteer (id=${id}) patched.`,
        ...(data ? { data } : {}),
      });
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
      const volunteerRepository = fastify.db.volunteerRepository;
      const volunteer = await volunteerRepository.findOne({
        where: { id },
        relations: { ownerAgent: true },
        select: {
          id: true,
          dealId: true,
          personId: true,
          ownerAgentId: true,
          ownerAgent: { id: true, engagementStatus: true },
        },
      });

      if (!volunteer) {
        throw new NotFoundError(`Volunteer (id:${id}) not found.`);
      }
      if (groupScope !== null) {
        if (!isAgentAdminInGroupScope(groupScope, volunteer.ownerAgentId)) {
          throw new UnauthorizedError("Permission denied");
        }
        if (isInactive(volunteer.ownerAgent)) {
          throw new UnauthorizedError("This NGO is inactive.");
        }
      }

      const { dealId, personId } = volunteer;

      const linkedOpportunityIds = (
        await fastify.db.opportunityVolunteerRepository.find({
          where: { volunteerId: id },
        })
      ).map((ov) => ov.opportunityId);

      let eraseSummary: ErasePersonPiiSummary | undefined;

      await dataSource.manager.transaction(async (manager) => {
        await manager.delete(Volunteer, { id });
        await deleteVolunteerNotes(manager, id);
        if (dealId) {
          await manager.delete(Deal, { id: dealId });
        }
        if (personId) {
          eraseSummary = await erasePersonPii(manager, personId);
        }
      });

      await Promise.all(
        linkedOpportunityIds.map((oId) => updateOpportunityMatching(oId)),
      );

      const message = buildEraseSummaryMessage(
        `Volunteer (id:${id})`,
        eraseSummary,
      );

      return reply.status(200).send({ message });
    },
  );
}
