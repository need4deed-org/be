import { FastifyInstance, FastifyRequest } from "fastify";
import {
  AgentMembershipStatus,
  ApiOpportunityPatch,
  EntityTableName,
  Lang,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, FindOptionsWhere, In } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config";
import { dataSource } from "../../data/data-source";
import Address from "../../data/entity/location/address.entity";
import DealActivity from "../../data/entity/m2m/deal-activity";
import DealLanguage from "../../data/entity/m2m/deal-language";
import DealSkill from "../../data/entity/m2m/deal-skill";
import DealTimeslot from "../../data/entity/m2m/deal-timeslot";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Agent from "../../data/entity/opportunity/agent.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import {
  logOpportunityChanges,
  OpportunityChange,
  opportunityChangeDetail,
} from "../../data/utils";
import {
  alertOnChange,
  areAgentsInSameGroup,
  assertAppointmentNotTooSoon,
  getAgentOpportunityEditNotificationText,
  getEntitySnapshot,
  getOrCreateTimeslot,
  getPostcode,
  impliesAgentSearching,
  isActiveAgentMember,
  isAgentInGroup,
  isAgentInGroupScope,
  isInactive,
  isStaffRole,
  patchEntity,
  resolveGroupCoordinatorScope,
  setAgentSearching,
  syncOnetimeTimeslot,
  updateOptionList,
  upsertOnetimer,
} from "../../server/utils";
import { engagementChangeDetail } from "../../server/utils/data/engagement-change-detail";
import {
  divertTranslatedEdits,
  promoteEditOverGuessedOriginal,
  queueOpportunityTranslation,
} from "../../server/utils/data/translate-opportunities";
import { parseOpportunity } from "../dto";
import {
  assertAddressAllowedForType,
  parseOpportunityAddress,
} from "../dto/parser-opportunity-address";
import {
  assertOpportunityTextLengths,
  assertValidMainCommunicationLanguages,
} from "../dto/parser-opportunity-patch-data";
import { getDateObj } from "../utils";
import {
  clearStaleAccompanying,
  removeOwnAddress,
  syncAppointmentDistrict,
  upsertOwnAddress,
} from "./opportunity-address";

type ParsedPatch = ReturnType<typeof parseOpportunity>;

type PatchContext = {
  fastify: FastifyInstance;
  request: FastifyRequest;
  body: ApiOpportunityPatch;
  opportunity: Opportunity;
  dealId: number;
  parsed: ParsedPatch;
  effectiveType: OpportunityType;
  switchedToAccompanying: boolean;
  agentLinkId: number | undefined;
  contactLinkId: number | undefined;
  linkedAgent: Agent | null;
  effectiveAgentId: number | undefined;
  ownAddress: Pick<Address, "street" | "city" | "postcodeId"> | undefined;
};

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

export async function assertCanPatchOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
  body: ApiOpportunityPatch,
): Promise<Opportunity> {
  const opportunity = await fastify.db.opportunityRepository.findOne({
    where: { id },
    relations: { agent: true },
  });

  if (!opportunity) {
    throw new NotFoundError(`Opportunity (id:${id}) not found.`);
  }

  const agentBody = (body as unknown as Record<string, unknown>).agent as
    | { id?: number }
    | undefined;
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (groupScope !== null) {
    if (!isAgentInGroupScope(groupScope, opportunity.agentId)) {
      throw new NotFoundError(`Opportunity (id:${id}) not found.`);
    }
    const isGroupOpp = isAgentInGroup(groupScope, opportunity.agentId);
    if (isGroupOpp && isInactive(opportunity.agent)) {
      throw new UnauthorizedError("This NGO is inactive.");
    }
    if (agentBody?.id !== undefined && agentBody.id !== opportunity.agentId) {
      const canMove = isGroupOpp
        ? areAgentsInSameGroup(groupScope, opportunity.agentId, agentBody.id)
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
  } else if (request.authUser?.role === UserRole.AGENT) {
    if (!(await isActiveAgentMember(request, opportunity.agentId))) {
      throw new UnauthorizedError(
        "Agents can only update opportunities belonging to their own agent.",
      );
    }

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

  return opportunity;
}

function assertAccompanyingDetailsOnSwitch(
  opportunity: Opportunity,
  body: ApiOpportunityPatch,
): void {
  if (
    body.opportunity_type !== OpportunityType.ACCOMPANYING ||
    opportunity.accompanyingId
  ) {
    return;
  }
  const details = body.accompanyingDetails;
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

function moveInfoForType(
  opportunity: Opportunity,
  opportunityObj: ParsedPatch["opportunity"],
  effectiveType: OpportunityType,
): void {
  if (!opportunityObj) {
    return;
  }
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

async function resolveLinkedAgent(
  fastify: FastifyInstance,
  agentLinkId: number | undefined,
): Promise<Agent | null> {
  if (agentLinkId === undefined) {
    return null;
  }
  const linkedAgent = await fastify.db.agentRepository.findOne({
    where: { id: agentLinkId },
  });
  if (!linkedAgent) {
    throw new NotFoundError("The selected NGO could not be found.");
  }
  return linkedAgent;
}

async function assertContactMembership(
  fastify: FastifyInstance,
  effectiveAgentId: number | undefined,
  contactLinkId: number | undefined,
): Promise<void> {
  if (contactLinkId === undefined) {
    return;
  }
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

function contactOnAgentRelink(request: FastifyRequest): number | null {
  return request.authUser?.role === UserRole.AGENT
    ? (request.authUser.personId ?? null)
    : null;
}

async function collectAuditChanges(
  ctx: PatchContext,
): Promise<OpportunityChange[]> {
  const { fastify, request, opportunity, agentLinkId, contactLinkId } = ctx;
  const opportunityObj = ctx.parsed.opportunity;
  const nextContactPersonId =
    contactLinkId !== undefined
      ? contactLinkId
      : agentLinkId !== undefined
        ? contactOnAgentRelink(request)
        : opportunity.contactPersonId;
  const changes: OpportunityChange[] = [];
  if (
    opportunityObj?.status !== undefined &&
    opportunityObj.status !== opportunity.status
  ) {
    changes.push({
      type: "status-changed",
      detail: engagementChangeDetail(opportunity.status, opportunityObj.status),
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
        agentLabel(ctx.linkedAgent),
      ),
    });
  }
  if ((nextContactPersonId ?? null) !== (opportunity.contactPersonId ?? null)) {
    changes.push({
      type: "contact-changed",
      detail: opportunityChangeDetail.contact,
    });
  }
  return changes;
}

async function writeOpportunityFields(
  manager: EntityManager,
  ctx: PatchContext,
  submitted: { title?: string; info?: string | null },
  editLang: Lang | null,
  changes: OpportunityChange[],
): Promise<number> {
  const { fastify, request, body, opportunity, effectiveType } = ctx;
  const { opportunity: opportunityObj, agent } = ctx.parsed;
  const id = opportunity.id;
  let written = 0;
  if (body.originalLanguage) {
    await fastify.translation.setOriginalLanguage(
      manager,
      EntityTableName.OPPORTUNITY,
      id,
      body.originalLanguage,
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
      editLang,
    );
    assertOpportunityTextLengths(opportunityObj, opportunity);
    const success = await patchEntity(
      Opportunity,
      opportunityObj,
      opportunity.id,
      manager,
    );
    if (!success) {
      throw new NotFoundError(`Opportunity (id:${opportunity.id}) not found.`);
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
      written > 0 &&
      (await promoteEditOverGuessedOriginal(
        manager,
        id,
        effectiveType,
        editLang,
      ))
    ) {
      ({
        title: opportunity.title,
        info: opportunity.info,
        originalLanguageId: opportunity.originalLanguageId,
      } = await manager.findOneByOrFail(Opportunity, { id }));
    }

    if (
      ctx.effectiveAgentId &&
      opportunityObj.status &&
      impliesAgentSearching(opportunityObj.status)
    ) {
      await setAgentSearching(ctx.effectiveAgentId, manager);
    }
  }

  if (ctx.agentLinkId !== undefined) {
    const contactReset: Partial<Opportunity> =
      ctx.contactLinkId !== undefined
        ? {}
        : { contactPersonId: contactOnAgentRelink(request) };
    const success = await patchEntity(
      Opportunity,
      {
        agentId: ctx.agentLinkId,
        ...contactReset,
      } as Partial<Opportunity>,
      opportunity.id,
      manager,
    );
    if (!success) {
      throw new BadRequestError("Relinking opportunity agent failed.");
    }
  } else if (agent) {
    const success = await patchEntity(
      Agent,
      agent,
      opportunity.agentId,
      manager,
    );
    if (!success) {
      throw new NotFoundError(
        `Agent (id:${opportunity.agentId}) not found while patching opportunity.`,
      );
    }
  }

  if (ctx.contactLinkId !== undefined) {
    const success = await patchEntity(
      Opportunity,
      { contactPersonId: ctx.contactLinkId } as Partial<Opportunity>,
      opportunity.id,
      manager,
    );
    if (!success) {
      throw new BadRequestError("Relinking opportunity contact failed.");
    }
  }

  if (ctx.ownAddress) {
    await upsertOwnAddress(manager, opportunity, ctx.ownAddress);
  } else if (
    body.address === null ||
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
}

async function writeAccompanying(
  manager: EntityManager,
  ctx: PatchContext,
): Promise<void> {
  const { body, opportunity } = ctx;
  const { accompanying } = ctx.parsed;
  if (!accompanying || ctx.effectiveType !== OpportunityType.ACCOMPANYING) {
    if (ctx.switchedToAccompanying && opportunity.accompanyingId) {
      await syncAppointmentDistrict(manager, opportunity.id);
    }
    return;
  }

  const appointmentPostcodeValue =
    body.accompanyingDetails?.appointmentPostcode;
  if (appointmentPostcodeValue !== undefined) {
    const postcode = await getPostcode(appointmentPostcodeValue, { manager });
    if (!postcode) {
      throw new BadRequestError(
        `Postcode "${appointmentPostcodeValue}" not found.`,
      );
    }
    accompanying.postcodeId = postcode.id;
  }

  if (opportunity.accompanyingId) {
    const success = await patchEntity(
      Accompanying,
      accompanying,
      opportunity.accompanyingId,
      manager,
    );
    if (success && (accompanying.postcodeId || ctx.switchedToAccompanying)) {
      await syncAppointmentDistrict(manager, opportunity.id);
    }
    if (!success) {
      throw new BadRequestError(
        "Patching accompanying failed while patching opportunity.",
      );
    }
  } else if (body.opportunity_type === OpportunityType.ACCOMPANYING) {
    const newAccompanying = Object.assign(new Accompanying(), accompanying);
    try {
      await manager.save(Accompanying, newAccompanying);
      await manager.update(Opportunity, opportunity.id, {
        accompanyingId: newAccompanying.id,
      });
    } catch {
      throw new BadRequestError("Saving new accompanying failed");
    }
    await syncAppointmentDistrict(manager, opportunity.id);
  }
}

async function writeOnetimer(
  manager: EntityManager,
  ctx: PatchContext,
): Promise<void> {
  const { body, opportunity, effectiveType } = ctx;
  const resolvedOnetimerDate =
    effectiveType === OpportunityType.EVENTS
      ? body.event?.date && body.event?.time
        ? getDateObj(body.event.date, body.event.time)
        : undefined
      : effectiveType === OpportunityType.ACCOMPANYING
        ? ctx.parsed.onetimerDate
        : undefined;

  if (!resolvedOnetimerDate) {
    return;
  }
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
  if (effectiveType === OpportunityType.EVENTS && !ctx.parsed.schedule) {
    await syncOnetimeTimeslot(ctx.dealId, resolvedOnetimerDate, manager);
  }
}

async function clearStaleTypeData(
  manager: EntityManager,
  ctx: PatchContext,
): Promise<void> {
  const { opportunity, effectiveType } = ctx;
  if (
    effectiveType === OpportunityType.REGULAR &&
    opportunity.type !== OpportunityType.REGULAR &&
    (opportunity.accompanyingId || opportunity.onetimerId)
  ) {
    await clearStaleAccompanying(manager, opportunity, {
      alsoClearOnetimer: true,
      keepDistrict: !!ctx.ownAddress,
    });
  }

  if (
    effectiveType === OpportunityType.EVENTS &&
    opportunity.type !== OpportunityType.EVENTS &&
    opportunity.accompanyingId
  ) {
    await clearStaleAccompanying(manager, opportunity, {
      alsoClearOnetimer: false,
      keepDistrict: !!ctx.ownAddress,
    });
  }
}

async function writeDealLists(
  manager: EntityManager,
  ctx: PatchContext,
): Promise<void> {
  const { dealId } = ctx;
  const { schedule, languages, activities, skills } = ctx.parsed;
  const update = <M extends { id: number }, L extends { id: number | string }>(
    m2mEntity: new () => M,
    list: L[],
    scope?: FindOptionsWhere<M>,
  ) => updateOptionList(dealId, m2mEntity, list, "deal", manager, scope);

  if (
    ctx.body.opportunity_type === OpportunityType.ACCOMPANYING &&
    !(await update(DealTimeslot, []))
  ) {
    throw new BadRequestError(
      `Availability for opportunity (deal_id:${dealId}) not cleared.`,
    );
  }

  if (schedule) {
    const success = await update(
      DealTimeslot,
      await Promise.all(
        schedule.map((scheduleObject) => {
          if (scheduleObject.id) {
            return { id: scheduleObject.id };
          }
          return getOrCreateTimeslot(scheduleObject, manager);
        }),
      ),
    );
    if (!success) {
      throw new BadRequestError(
        `Availability for volunteer (id=${ctx.opportunity.id}) not updated.`,
      );
    }
  }

  if (languages) {
    const success = await update(DealLanguage, languages.items, {
      purpose: In(languages.purposes),
    });
    if (!success) {
      throw new BadRequestError(
        `Languages for opportunity (deal_id:${dealId}) not updated.`,
      );
    }
  }

  if (activities) {
    const success = await update(DealActivity, activities);
    if (!success) {
      throw new BadRequestError(
        `Activities for opportunity (deal_id:${dealId}) not updated.`,
      );
    }
  }

  if (skills) {
    const success = await update(DealSkill, skills);
    if (!success) {
      throw new BadRequestError(
        `Skills for opportunity (deal_id:${dealId}) not updated.`,
      );
    }
  }
}

async function alertAgentEdit(
  ctx: PatchContext,
  wasChanged: () => Promise<boolean>,
): Promise<void> {
  const { fastify, opportunity, effectiveAgentId } = ctx;
  await alertOnChange(wasChanged, async () => {
    const editingAgent =
      ctx.linkedAgent ??
      (await fastify.db.agentRepository.findOneBy({
        id: effectiveAgentId,
      }));
    fastify.notify.arrival(
      getAgentOpportunityEditNotificationText(
        ctx.parsed.opportunity?.title ?? opportunity.title,
        opportunity.id,
        editingAgent?.title ?? `id:${effectiveAgentId}`,
        effectiveAgentId !== opportunity.agentId,
      ),
    );
  });
}

export async function patchOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  opportunity: Opportunity,
  body: ApiOpportunityPatch,
  editLang: Lang | null,
): Promise<void> {
  const role = request.authUser?.role;
  const id = opportunity.id;

  const dealId = opportunity.dealId;
  if (!dealId) {
    throw new Error(`Opportunity id:${id} is lacking a deal.`);
  }

  await assertValidMainCommunicationLanguages(
    body.languagesMain,
    fastify.db.languageRepository,
  );

  const parsed = parseOpportunity(body, opportunity.type);
  const agentLinkId = body.agent?.id;
  const contactLinkId = body.contact?.id;

  assertAccompanyingDetailsOnSwitch(opportunity, body);

  const effectiveType = body.opportunity_type ?? opportunity.type;
  const switchedToAccompanying =
    body.opportunity_type === OpportunityType.ACCOMPANYING &&
    opportunity.type !== OpportunityType.ACCOMPANYING;
  assertAddressAllowedForType(effectiveType, body.address);
  if (effectiveType === OpportunityType.ACCOMPANYING && parsed.onetimerDate) {
    if (!body.accompanyingDetails?.appointmentTime && !isStaffRole(role)) {
      throw new BadRequestError("The appointment time is required.");
    }
    const current =
      opportunity.onetimerId && !switchedToAccompanying
        ? await fastify.db.onetimerRepository.findOneBy({
            id: opportunity.onetimerId,
          })
        : null;
    assertAppointmentNotTooSoon(parsed.onetimerDate, role, current?.date);
  }
  const submitted = {
    title: parsed.opportunity?.title,
    info: parsed.opportunity?.info,
  };

  moveInfoForType(opportunity, parsed.opportunity, effectiveType);

  if (
    effectiveType === OpportunityType.EVENTS &&
    opportunity.type !== OpportunityType.EVENTS
  ) {
    if (!body.event?.date || !body.event?.time) {
      throw new BadRequestError(
        'Event date and time are required when changing opportunity type to "events".',
      );
    }
  }

  const linkedAgent = await resolveLinkedAgent(fastify, agentLinkId);
  const effectiveAgentId = agentLinkId ?? opportunity.agentId;
  await assertContactMembership(fastify, effectiveAgentId, contactLinkId);

  const ownAddress = body.address
    ? await parseOpportunityAddress(body.address)
    : undefined;

  const ctx: PatchContext = {
    fastify,
    request,
    body,
    opportunity,
    dealId,
    parsed,
    effectiveType,
    switchedToAccompanying,
    agentLinkId,
    contactLinkId,
    linkedAgent,
    effectiveAgentId,
    ownAddress,
  };

  const takeSnapshot = () =>
    getEntitySnapshot(Opportunity, id, snapshotRelations, ["searchStatus"]);
  const snapshotBefore =
    role === UserRole.AGENT && effectiveAgentId ? await takeSnapshot() : null;
  const takeDetailsSnapshot = () =>
    getEntitySnapshot(
      Opportunity,
      id,
      snapshotRelations.filter((relation) => relation !== "agent"),
      ["status", "statusMatch", "agentId", "contactPersonId", "searchStatus"],
    );
  const detailsBefore = await takeDetailsSnapshot();

  const changes = await collectAuditChanges(ctx);
  let translatedEdits = 0;

  try {
    translatedEdits = await dataSource.manager.transaction(async (manager) => {
      const written = await writeOpportunityFields(
        manager,
        ctx,
        submitted,
        editLang,
        changes,
      );
      await writeAccompanying(manager, ctx);
      await writeOnetimer(manager, ctx);
      await clearStaleTypeData(manager, ctx);
      await writeDealLists(manager, ctx);
      return written;
    });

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
      await alertAgentEdit(
        ctx,
        async () =>
          translatedEdits > 0 || snapshotBefore !== (await takeSnapshot()),
      );
    }
  }
}
