import {
  EntityTableName,
  Lang,
  TranslatedIntoType,
  TranslationOrigin,
} from "need4deed-sdk";
import { FindOptionsWhere, IsNull, Not, Repository } from "typeorm";
import { BadRequestError, NotFoundError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import FieldTranslation from "../../../data/entity/field_translation.entity";
import Language from "../../../data/entity/profile/language.entity";
import { getRepository } from "../../../data/utils";
import logger from "../../../logger";
import {
  getTranslatedEntity,
  isTranslatedEntityType,
} from "../../../services/translation/registry";
import { tryCatch } from "../../../services/utils";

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
