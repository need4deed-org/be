import {
  ApiLanguage,
  ApiOptionLists,
  EntityTableName,
  Lang,
  LangPurpose,
  OptionItem,
} from "need4deed-sdk";
import { DataSource, FindOptionsWhere, In } from "typeorm";
import { BadRequestError, NotFoundError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import FieldTranslation from "../../../data/entity/field_translation.entity";
import District from "../../../data/entity/location/district.entity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Option from "../../../data/entity/option.entity";
import Language from "../../../data/entity/profile/language.entity";
import { getRepository } from "../../../data/utils";
import logger from "../../../logger";
import {
  dealLanguageKey,
  RESIDENTS_LANGUAGE_PURPOSES,
} from "../../../services/dto/utils";
import {
  getTranslatedEntity,
  isTranslatedEntityType,
} from "../../../services/translation/registry";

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
  scope: FindOptionsWhere<M> = {},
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
        ...scope,
        [hostId]: hostIdValue,
      } as FindOptionsWhere<M>;

      const currentList = await m2mRepository.find({ where });

      if (currentList.length > 0) {
        await m2mRepository.delete(currentList.map(({ id }) => id));
      }

      const purposeOf = (item: L) =>
        (item as unknown as Pick<ApiLanguage, "purpose">).purpose ??
        LangPurpose.GENERAL;
      const itemKey = (item: L) =>
        listName === "language"
          ? dealLanguageKey(item.id, purposeOf(item))
          : `${item.id}`;
      const seen = new Set<string>();
      const uniqueList = list.filter((item) => {
        const key = itemKey(item);
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });

      const currentLanguages = currentList as unknown as Pick<
        DealLanguage,
        "languageId" | "purpose" | "proficiency"
      >[];
      const currentProficiency = (item: L) => {
        const purposes =
          purposeOf(item) === LangPurpose.RECIPIENT
            ? RESIDENTS_LANGUAGE_PURPOSES
            : [purposeOf(item)];
        const replaced = purposes
          .map((purpose) =>
            currentLanguages.find(
              (row) =>
                row.languageId === Number(item.id) && row.purpose === purpose,
            ),
          )
          .find(Boolean);
        return replaced?.proficiency ?? undefined;
      };

      const newList = uniqueList.map((item) => {
        const newItem = new m2mEntity({
          [hostId]: hostIdValue,
          [listItemId]: item.id,
          ...(listName === "language"
            ? {
                proficiency:
                  (item as unknown as Partial<Pick<ApiLanguage, "proficiency">>)
                    .proficiency ?? currentProficiency(item),
                purpose: purposeOf(item),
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
      `Error ${error.message} updating list: ${m2mEntity.name} for ${rootEntity} id=${rootId}`,
    );
    return false;
  }
}
