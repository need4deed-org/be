import {
  AgentVolunteerSearchType,
  ApiAvailability,
  ApiDocumentGet,
  ApiOptionLists,
  ApiVolunteerGet,
  EntityTableName,
  Lang,
  Occasionally,
  OccasionalType,
  OpportunityStatusType,
  OptionById,
  OptionItem,
  SortOrder,
  TranslatedIntoType,
  TranslationOrigin,
} from "need4deed-sdk";
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  IsNull,
  Not,
  QueryFailedError,
  Repository,
} from "typeorm";
import { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity";
import { BadRequestError, NotFoundError } from "../../../config";
import { CDNBaseUrl } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Comment from "../../../data/entity/comment.entity";
import Deal from "../../../data/entity/deal.entity";
import Document from "../../../data/entity/document.entity";
import FieldTranslation from "../../../data/entity/field_translation.entity";
import Address from "../../../data/entity/location/address.entity";
import District from "../../../data/entity/location/district.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentLanguage from "../../../data/entity/m2m/agent-language";
import AgentService from "../../../data/entity/m2m/agent-service";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Onetimer from "../../../data/entity/opportunity/onetimer.entity";
import Option from "../../../data/entity/option.entity";
import Person from "../../../data/entity/person.entity";
import Language from "../../../data/entity/profile/language.entity";
import Timeslot from "../../../data/entity/time/timeslot.entity";
import Timeline from "../../../data/entity/timeline.entity";
import VolunteerLeadFrom from "../../../data/entity/volunteer/volunteer-lead-from.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import {
  getPostcode,
  getRepository,
  getRRULE,
  getStartEnd,
} from "../../../data/utils";
import logger from "../../../logger";
import { volunteerSerializer } from "../../../services";
import {
  getTranslatedEntity,
  isTranslatedEntityType,
} from "../../../services/translation/registry";
import { tryCatch } from "../../../services/utils";
import { maskPii } from "../pii/mask";
import { CallerVisibility } from "../pii/visible-persons";
import { CommentReadScope, commentReadWhere } from "./comment-read-scope";
import { findVolunteerIdsActiveFromOnetimer } from "./onetimer-active-period";

export { getPostcode } from "../../../data/utils";

export async function getProfileEntityByTitle<
  E extends new () => { title: string; id: number },
  M extends object,
>(
  entityTitle: string,
  entityType: EntityTableName,
  entity: E,
  m2mEntity: new (_args: unknown) => M,
  key?: keyof M,
): Promise<M | null> {
  const instance = await getInstanceByTranslation(
    entityTitle,
    entity,
    entityType,
  );

  if (instance) {
    const profileEntity = new m2mEntity({
      [key ? key : entityType.toLowerCase()]: instance,
    });

    return profileEntity;
  }

  return null;
}

export async function getTimeslot(
  timeslotData: Partial<Timeslot>,
): Promise<Timeslot> {
  const timeslotRepository = getRepository(dataSource, Timeslot);

  let timeslot = await timeslotRepository.findOneBy(timeslotData);
  if (!timeslot) {
    timeslot = new Timeslot(timeslotData);
  }

  return timeslot;
}

export async function getInstanceByTranslation<
  E extends new () => { id: number; title: string },
>(
  entityTitle: string,
  entity: E,
  entityType: EntityTableName,
): Promise<InstanceType<E> | null> {
  const repository = getRepository(dataSource, entity);
  let instance = await repository.findOneBy({ title: entityTitle });
  if (!instance && isTranslatedEntityType(entityType)) {
    const fieldTranslationRepository = getRepository(
      dataSource,
      FieldTranslation,
    );
    const { fk } = getTranslatedEntity(entityType);

    const translation = await fieldTranslationRepository.findOne({
      where: {
        [fk]: Not(IsNull()),
        translation: entityTitle,
        origin: TranslationOrigin.REFERENCE,
      } as FindOptionsWhere<FieldTranslation>,
    });
    if (translation) {
      instance = await repository.findOneBy({
        id: translation[fk] as number,
      });
    }
  }

  if (instance) {
    return instance as InstanceType<E>;
  }

  return null;
}

export async function addTranslatedFields(
  entities: { id: number; deal?: Deal }[],
  isoCode: Lang,
) {
  let language: Language;
  let languageRepository: Repository<Language>;
  let fieldTranslationRepository: Repository<FieldTranslation>;
  try {
    fieldTranslationRepository = getRepository(dataSource, FieldTranslation);
    languageRepository = getRepository(dataSource, Language);
    language = await languageRepository.findOne({ where: { isoCode } });
    if (!language) {
      throw new Error(`Language ${isoCode} not found.`);
    }
  } catch (error) {
    logger.warn(`Error loading language: ${error}`);
    throw new Error(error.message);
  }
  logger.info("Translating deal fields");
  for (const entity of entities) {
    try {
      for (const pl of entity.deal?.dealLanguage ?? []) {
        const translation = await fieldTranslationRepository.findOne({
          where: {
            language,
            translatedLanguageId: pl.language.id,
          },
        });
        pl.language.translation = translation?.translation
          ? translation?.translation
          : pl.language.translation;
      }
      for (const pa of entity.deal?.dealActivity ?? []) {
        const translation = await fieldTranslationRepository.findOne({
          where: {
            language,
            activityId: pa.activity.id,
          },
        });
        pa.activity.translation = translation?.translation
          ? translation?.translation
          : pa.activity.translation;
      }
      for (const ps of entity.deal?.dealSkill ?? []) {
        const translation = await fieldTranslationRepository.findOne({
          where: {
            language,
            skillId: ps.skill.id,
          },
        });
        ps.skill.translation = translation?.translation
          ? translation?.translation
          : ps.skill.translation;
      }
    } catch (error) {
      logger.warn(
        `Error occurred while adding translations to entity id:${entity.id} ${error}`,
      );
    }
  }
}

export async function getVolunteerComments(
  volunteer: Volunteer,
  readScope: CommentReadScope = "all",
) {
  if (readScope === "none") {
    return [];
  }
  const commentRepository = getRepository(dataSource, Comment);
  const relations = ["user", "user.person"];
  const base: FindOptionsWhere<Comment> = {
    entityType: EntityTableName.VOLUNTEER,
    entityId: volunteer.id,
  };
  const comments = await commentRepository.find({
    where: readScope === "all" ? base : commentReadWhere(base, readScope),
    order: { updatedAt: "DESC" },
    relations,
  });

  return comments;
}

export async function getTimedEvents(
  volunteer: Volunteer,
  includeLeadFrom = false,
) {
  const timelineRepository = getRepository(dataSource, Timeline);
  const events = await timelineRepository.find({
    where: {
      targetEntityType: EntityTableName.VOLUNTEER,
      targetEntityId: volunteer.id,
      ...(includeLeadFrom
        ? {}
        : { contentEntityType: Not(EntityTableName.LEAD) }),
    },
    order: { timestamp: "DESC" },
  });

  return events;
}

export const optionLists: readonly EntityTableName[] = [
  EntityTableName.LANGUAGE,
  EntityTableName.DISTRICT,
  EntityTableName.ACTIVITY,
  EntityTableName.SKILL,
  EntityTableName.LEAD,
  EntityTableName.AGENT_TYPE,
  EntityTableName.SERVICE,
];

export async function getOptions(
  list: EntityTableName | undefined,
  language: Lang,
): Promise<ApiOptionLists> {
  const optionRepository = getRepository(dataSource, Option);
  const fieldTranslationRepository = getRepository(
    dataSource,
    FieldTranslation,
  );
  const languageRepository = getRepository(dataSource, Language);
  const lang = await languageRepository.findOne({
    where: { isoCode: language },
  });
  if (!lang) {
    throw new Error(`Language ${language} not found.`);
  }
  const languageId = lang.id;

  async function getList(itemType: EntityTableName): Promise<OptionItem[]> {
    const options = await optionRepository.find({
      where: { itemType },
    });

    if (isTranslatedEntityType(itemType)) {
      const { fk } = getTranslatedEntity(itemType);
      const rows = await fieldTranslationRepository.find({
        where: {
          [fk]: In(options.map(({ itemId }) => itemId)),
          fieldName: "title",
          languageId,
        } as FindOptionsWhere<FieldTranslation>,
      });
      const items = rows.map((row) => ({
        translation: row.translation,
        entityId: row[fk] as number,
      }));

      if (itemType === EntityTableName.LANGUAGE) {
        const languages = await languageRepository.findBy({
          id: In(items.map(({ entityId }) => entityId)),
        });
        const isoCodeById = new Map(languages.map((l) => [l.id, l.isoCode]));
        return items.map(({ translation, entityId }) => ({
          title: translation,
          id: entityId,
          isoCode: isoCodeById.get(entityId),
        }));
      }

      return items.map(({ translation, entityId }) => ({
        title: translation,
        id: entityId,
      }));
    }

    if (itemType === EntityTableName.DISTRICT) {
      const districtRepository = getRepository(dataSource, District);
      const items = await districtRepository.find({
        where: {
          id: In(options.map(({ itemId }) => itemId)),
        },
      });

      return items.map(({ title, id }) => ({ title, id }));
    }

    return [];
  }

  if (!list) {
    const lists: ApiOptionLists = {};
    for (const itemType of optionLists) {
      lists[itemType] = await getList(itemType);
    }
    return lists;
  }

  if (!optionLists.includes(list)) {
    throw new BadRequestError(`Unknown option list: ${list}`);
  }

  return { [list]: await getList(list) };
}

export async function patchEntity<E extends { id: number }>(
  entity: new () => E,
  data: Partial<E>,
  entityId?: number,
  manager: DataSource | EntityManager = dataSource,
): Promise<boolean | void> {
  const repository = getRepository(manager, entity);

  const id = entityId || data?.id;
  if (!id) {
    throw new BadRequestError("Missing id for object update.");
  }

  return await repository
    .update({ id } as FindOptionsWhere<E>, data as QueryDeepPartialEntity<E>)
    .then((response) => response.affected === 1)
    .catch((error) => {
      if (error instanceof QueryFailedError) {
        throw new BadRequestError(
          `Invalid data for patching:${entity.name} object id:${id}`,
        );
      }
    });
}

const AGENT_SEARCH_CASCADE_STATUSES = new Set<OpportunityStatusType>([
  OpportunityStatusType.NEW,
  OpportunityStatusType.ACTIVE,
  OpportunityStatusType.SEARCHING,
]);

export function impliesAgentSearching(status: OpportunityStatusType): boolean {
  return AGENT_SEARCH_CASCADE_STATUSES.has(status);
}

export async function setAgentSearching(
  agentId: number,
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  await patchEntity(
    Agent,
    { searchStatus: AgentVolunteerSearchType.SEARCHING } as Partial<Agent>,
    agentId,
    manager,
  );
}

export async function patchAddress(
  addressData: Partial<Address>,
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<boolean> {
  const address = { ...addressData } as Address;

  if (postcodeData?.id || postcodeData?.value) {
    const postcodeId = await resolvePostcodeId(postcodeData, manager);
    if (!postcodeId) {
      return false;
    }
    address.postcodeId = postcodeId;
  }

  return Boolean(await patchEntity(Address, address, undefined, manager));
}

export async function resolvePostcodeId(
  postcodeData: Partial<Postcode> | undefined,
  manager: DataSource | EntityManager = dataSource,
): Promise<number | undefined> {
  if (postcodeData?.id) {
    return postcodeData.id;
  }
  if (!postcodeData?.value) {
    return undefined;
  }
  const postcode = await getPostcode(postcodeData.value, {
    createOnlyGerman: true,
    manager,
  });
  return postcode?.id;
}

export async function resolveAddressPostcode(
  value: string | undefined,
  manager: DataSource | EntityManager = dataSource,
): Promise<Partial<Postcode>> {
  if (!value) {
    return {};
  }
  const id = await resolvePostcodeId({ value }, manager);
  if (!id) {
    throw new BadRequestError("Address not saved: invalid postcode.");
  }
  return { id };
}

export async function createAddress(
  addressData: Partial<Address>,
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<Address | null> {
  const addressRepository = getRepository(manager, Address);

  const postcodeId = await resolvePostcodeId(postcodeData, manager);
  if (!postcodeId) {
    return null;
  }

  const address = addressRepository.create({ ...addressData, postcodeId });
  return await addressRepository.save(address);
}

export async function isAddressShared(
  addressId: number,
  manager: DataSource | EntityManager = dataSource,
  {
    exceptOrganizationId,
    exceptPersonId,
  }: { exceptOrganizationId?: number; exceptPersonId?: number } = {},
): Promise<boolean> {
  const [{ shared }]: { shared: boolean }[] = await manager.query(
    `SELECT EXISTS (SELECT 1 FROM "agent" WHERE "address_id" = $1)
         OR EXISTS (SELECT 1 FROM "person" WHERE "address_id" = $1 AND "id" <> $3)
         OR EXISTS (SELECT 1 FROM "opportunity" WHERE "address_id" = $1)
         OR EXISTS (SELECT 1 FROM "organization" WHERE "address_id" = $1 AND "id" <> $2)
       AS "shared"`,
    [addressId, exceptOrganizationId ?? 0, exceptPersonId ?? 0],
  );
  return shared;
}

export async function deleteAddressIfUnshared(
  addressId: number,
  manager: EntityManager,
): Promise<void> {
  const repository = getRepository(manager, Address);
  const address = await repository.findOne({
    where: { id: addressId },
    lock: { mode: "pessimistic_write" },
  });
  if (address && !(await isAddressShared(addressId, manager))) {
    await repository.delete({ id: addressId });
  }
}

export async function patchOrReplaceAddress(
  personId: number,
  addressData: Partial<Address> & { id: number },
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<number | false> {
  if (
    manager instanceof EntityManager &&
    manager.queryRunner?.isTransactionActive
  ) {
    await manager.getRepository(Person).findOne({
      select: { id: true },
      where: { id: personId },
      lock: { mode: "pessimistic_write" },
    });
    await manager.getRepository(Address).findOne({
      where: { id: addressData.id },
      lock: { mode: "pessimistic_write" },
    });
  }

  const shared = await isAddressShared(addressData.id, manager, {
    exceptPersonId: personId,
  });
  if (!shared) {
    return (await patchAddress(addressData, postcodeData, manager))
      ? addressData.id
      : false;
  }

  const current = await getRepository(manager, Address).findOneBy({
    id: addressData.id,
  });
  if (!current) {
    return false;
  }

  const { id: _addressId, ...patchFields } = addressData;
  const created = await createAddress(
    {
      street: current.street,
      city: current.city,
      ...patchFields,
    },
    postcodeData?.id || postcodeData?.value
      ? postcodeData
      : { id: current.postcodeId },
    manager,
  );
  if (!created) {
    return false;
  }

  await getRepository(manager, Person).update(
    { id: personId },
    { addressId: created.id },
  );
  return created.id;
}

export async function updateAgentLanguages(
  agentId: number,
  languages: OptionById[],
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  const agentLanguageRepository = getRepository(manager, AgentLanguage);

  const desiredLanguageIds = [
    ...new Set(languages.map(({ id }) => Number(id))),
  ];
  const current = await agentLanguageRepository.find({ where: { agentId } });
  const currentLanguageIds = current.map(({ languageId }) => languageId);

  const toRemove = current.filter(
    ({ languageId }) => !desiredLanguageIds.includes(languageId),
  );
  const toAdd = desiredLanguageIds
    .filter((languageId) => !currentLanguageIds.includes(languageId))
    .map((languageId) => new AgentLanguage({ agentId, languageId }));

  if (toRemove.length > 0) {
    await agentLanguageRepository.delete(toRemove.map(({ id }) => id));
  }
  if (toAdd.length > 0) {
    await agentLanguageRepository.save(toAdd);
  }
}

export async function updateAgentServices(
  agentId: number,
  serviceIds: number[],
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  const agentServiceRepository = getRepository(manager, AgentService);

  const desiredServiceIds = [...new Set(serviceIds.map(Number))];
  const current = await agentServiceRepository.find({ where: { agentId } });
  const currentServiceIds = current.map(({ serviceId }) => serviceId);

  const toRemove = current.filter(
    ({ serviceId }) => !desiredServiceIds.includes(serviceId),
  );
  const toAdd = desiredServiceIds
    .filter((serviceId) => !currentServiceIds.includes(serviceId))
    .map((serviceId) => new AgentService({ agentId, serviceId }));

  if (toRemove.length > 0) {
    await agentServiceRepository.delete(toRemove.map(({ id }) => id));
  }
  if (toAdd.length > 0) {
    await agentServiceRepository.save(toAdd);
  }
}

function getDealRelationsAndIdFieldName(m2mEntityName: string) {
  const m2mRelationsMap: Record<
    string,
    {
      relations: string[];
      idFieldNames: [
        "deal",
        string,
        "language" | "activity" | "skill" | "district" | "timeslot",
        string,
      ];
    }
  > = {
    DealLanguage: {
      idFieldNames: ["deal", "dealId", "language", "languageId"],
      relations: [],
    },
    DealActivity: {
      idFieldNames: ["deal", "dealId", "activity", "activityId"],
      relations: [],
    },
    DealSkill: {
      idFieldNames: ["deal", "dealId", "skill", "skillId"],
      relations: [],
    },
    DealDistrict: {
      idFieldNames: ["deal", "dealId", "district", "districtId"],
      relations: [],
    },
    DealTimeslot: {
      idFieldNames: ["deal", "dealId", "timeslot", "timeslotId"],
      relations: [],
    },
  };

  return m2mRelationsMap[m2mEntityName];
}

export async function getOrCreateTimeslot(
  availabilityObject: ApiAvailability,
  manager = dataSource.manager,
): Promise<Timeslot> {
  const errorMsg = "Invalid availability object to get or create timeslot";

  const { day, daytime } = availabilityObject;
  if (!day || !daytime) {
    throw new BadRequestError(errorMsg);
  }

  let payload: FindOptionsWhere<Timeslot> | Partial<Timeslot>;

  const isOccasional = Object.values(Occasionally).includes(
    day as Occasionally,
  );

  if (isOccasional) {
    payload = Object.values(OccasionalType).includes(daytime as OccasionalType)
      ? { occasional: daytime as OccasionalType }
      : null;
  } else {
    const rrule = getRRULE(day);
    const { start, end } = getStartEnd(daytime) || {
      start: null,
      end: null,
    };
    if (rrule && start && end) {
      payload = { rrule, start, end };
    }
  }

  if (!payload) {
    throw new BadRequestError(errorMsg);
  }

  const repositoryTimeslot = getRepository(manager, Timeslot);
  let timeslot = await repositoryTimeslot.findOne({ where: payload });

  if (timeslot) {
    return timeslot;
  }

  timeslot = new Timeslot({ ...(payload as Partial<Timeslot>) });
  await repositoryTimeslot.save(timeslot);

  return timeslot;
}

export async function upsertOnetimer(
  existingOnetimerId: number | undefined,
  date: Date,
  manager: DataSource | EntityManager = dataSource,
): Promise<Pick<Onetimer, "id" | "date">> {
  const repository = getRepository(manager, Onetimer);
  if (existingOnetimerId) {
    await repository.update(existingOnetimerId, { date });
    return { id: existingOnetimerId, date };
  }
  const onetimer = new Onetimer({ date });
  await repository.save(onetimer);
  return onetimer;
}

export async function updateOptionList<
  M extends { id: number },
  L extends { id: number | string },
>(
  rootId: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  m2mEntity: new (_args?: any) => M,
  list: L[],
  rootEntity: string = "deal",
  entityManager = dataSource.manager,
): Promise<boolean> {
  const {
    relations,
    idFieldNames: [host, hostId, listName, listItemId],
  } = getDealRelationsAndIdFieldName(m2mEntity.name);

  try {
    await entityManager.transaction(async (manager) => {
      const rootRepository = getRepository(
        manager as unknown as DataSource,
        rootEntity,
      );
      const root = await rootRepository.findOne({
        where: { id: rootId },
        relations,
      });

      if (!root) {
        throw new NotFoundError(`Root id:${rootId} not found`);
      }

      const m2mRepository = getRepository(
        manager as unknown as DataSource,
        m2mEntity,
      );

      const hostIdValue = host === rootEntity ? root.id : root[host].id;

      const where = {
        [hostId]: hostIdValue,
      } as FindOptionsWhere<M>;

      const currentList = await m2mRepository.find({ where });

      if (currentList.length > 0) {
        await m2mRepository.delete(currentList.map(({ id }) => id));
      }

      const seen = new Set<L["id"]>();
      const uniqueList = list.filter((item) => {
        if (seen.has(item.id)) {
          return false;
        }
        seen.add(item.id);
        return true;
      });

      const newList = uniqueList.map((item) => {
        const newItem = new m2mEntity({
          [hostId]: hostIdValue,
          [listItemId]: item.id,
          ...(listName === "language"
            ? {
                proficiency: (item as unknown as { proficiency: string })
                  .proficiency,
                purpose: (item as unknown as { purpose: string }).purpose,
              }
            : {}),
        });

        return newItem;
      });

      await m2mRepository.save(newList);
    });

    return true;
  } catch (error) {
    logger.warn(
      `Error ${error.message} updating list: ${m2mEntity.name} for volunteer id=${rootId}`,
    );
    return false;
  }
}

export async function fetchVolunteerById(
  id: number,
  isoCode: Lang,
  relations: string[],
  maskContext?: CallerVisibility | null,
  commentReadScope: CommentReadScope = "all",
  includeLeadFrom = false,
): Promise<ApiVolunteerGet | null> {
  const volunteerRepository = getRepository(dataSource, Volunteer);

  const volunteer = await volunteerRepository.findOne({
    where: { id },
    relations,
    relationLoadStrategy: "query",
  });

  if (!volunteer) {
    return null;
  }

  await addTranslatedFields([volunteer], isoCode);

  const [timedEvents, comments, activeFromOnetimer, linkedAgents, leadFrom] =
    await Promise.all([
      getTimedEvents(volunteer, includeLeadFrom),
      getVolunteerComments(volunteer, commentReadScope),
      findVolunteerIdsActiveFromOnetimer(volunteerRepository.manager, [
        volunteer.id,
      ]),
      findLinkedAgents(volunteerRepository.manager, volunteer.id, maskContext),
      includeLeadFrom ? getVolunteerLeadFrom(volunteer.id, isoCode) : undefined,
    ]);

  if (maskContext) {
    maskPii(volunteer, maskContext);
    if (commentReadScope === "all") {
      maskPii(comments, maskContext);
    }
  }

  return {
    ...volunteerSerializer(volunteer, comments, timedEvents),
    activeFromOnetimer: activeFromOnetimer.has(volunteer.id),
    linkedAgents,
    ...(leadFrom === undefined ? {} : { leadFrom }),
  };
}

async function getVolunteerLeadFrom(
  volunteerId: number,
  isoCode: Lang,
): Promise<OptionItem[]> {
  const answers = await dataSource.getRepository(VolunteerLeadFrom).find({
    where: { volunteerId },
    relations: { leadFrom: true },
    order: { leadFromId: "ASC" },
  });
  if (!answers.length) {
    return [];
  }
  const options = await getOptions(EntityTableName.LEAD, isoCode);
  const titles = new Map(
    options[EntityTableName.LEAD]?.map(({ id, title }) => [id, title]),
  );
  return answers.map(({ leadFrom }) => ({
    id: leadFrom.id,
    title: titles.get(leadFrom.id) ?? leadFrom.title,
  }));
}

async function findLinkedAgents(
  manager: EntityManager,
  volunteerId: number,
  maskContext: CallerVisibility | null | undefined,
): Promise<OptionItem[]> {
  const rows: { id: number; title: string }[] = await manager.query(
    `SELECT a.id, a.title FROM volunteer_agent_link l
       JOIN agent a ON a.id = l.agent_id
      WHERE l.volunteer_id = $1
      ORDER BY a.title, a.id`,
    [volunteerId],
  );
  return rows
    .map(({ id, title }) => ({ id: Number(id), title }))
    .filter(({ id }) => !maskContext || maskContext.agentIds.has(id));
}

export async function getGerman(): Promise<Language> {
  const languageRepository = getRepository(dataSource, Language);
  const [german, error] = await tryCatch(
    languageRepository.findOne({ where: { isoCode: "de" } }),
  );

  if (error) {
    logger.warn(`Error fetching German language: ${error}`);
  }

  return german;
}

export function getOrderDirection(orderDirection: SortOrder): "ASC" | "DESC" {
  if (orderDirection === SortOrder.NewToOld) {
    return "DESC";
  }
  if (orderDirection === SortOrder.OldToNew) {
    return "ASC";
  }

  logger.warn(`Unknown sort order: ${orderDirection}, defaulting to DESC`);
  return "DESC";
}

export function getDocumentUrl(_s3Key: string): string {
  return `${process.env.MOCK_VOLUNTEER_DOC_S3_UPLOAD_URL}/volunteer/1/doc/download?url=${encodeURIComponent(`${CDNBaseUrl}/dev/test_pdf.pdf`)}`;
}

export async function getVolunteerDocuments(
  volunteerId: number,
): Promise<ApiDocumentGet[]> {
  const documentRepository = getRepository(dataSource, Document);
  const volunteerDocuments =
    (await documentRepository.find({ where: { volunteerId } })) || [];

  const apiDocuments: ApiDocumentGet[] = volunteerDocuments.map(
    (doc): ApiDocumentGet => ({
      id: doc.id,
      type: doc.type,
      originalName: doc.originalName,
      url: getDocumentUrl(doc.s3Key),
      mimeType: doc.mimeType,
      createdAt: doc.createdAt,
    }),
  );

  return apiDocuments;
}

export function normalizeStringArrayInput(input: string | string[]) {
  return Array.isArray(input) ? In(input) : input;
}

export async function setTranslationType(
  translation: TranslatedIntoType,
): Promise<number> {
  const isoCodeMap = {
    [TranslatedIntoType.DEUTSCHE]: "de",
    [TranslatedIntoType.ENGLISH_OK]: "en",
    [TranslatedIntoType.NO_TRANSLATION]: "zzz",
  };

  if (!isoCodeMap[translation]) {
    throw new Error(
      `Shouldn't happen that languageToTranslate is ${translation}`,
    );
  }

  const languageRepository = getRepository(dataSource, Language);

  const language = await languageRepository.findOne({
    where: { isoCode: isoCodeMap[translation] },
  });

  if (!language) {
    throw new Error(
      `Shouldn't happen that language:${isoCodeMap[translation]} not found.`,
    );
  }

  return language.id;
}

export async function getTranslationType(
  id: number,
): Promise<TranslatedIntoType> {
  const languageRepository = getRepository(dataSource, Language);
  const language = await languageRepository.findOneBy({ id });
  if (!language) {
    throw new NotFoundError("Language for accompanying not fond.");
  }

  switch (language.isoCode) {
    case "de":
      return TranslatedIntoType.DEUTSCHE;
    case "en":
      return TranslatedIntoType.ENGLISH_OK;
    case "zzz":
      return TranslatedIntoType.NO_TRANSLATION;
    default:
      throw new BadRequestError(
        `Cannot interpret ${language.title} as accompanying language.`,
      );
  }
}
