import { FastifyInstance } from "fastify";
import {
  EntityTableName,
  Lang,
  OpportunityType,
  TranslationOrigin,
  TranslationStatus,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import { dataSource } from "../../../data/data-source";
import FieldTranslation from "../../../data/entity/field_translation.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { languageHint } from "../../../services/translation/language-hint";
import {
  enqueue,
  setOriginalLanguage,
  sourceHashOf,
  sourceTextOf,
} from "../../../services/translation/queue";
import { translatedEntities } from "../../../services/translation/registry";
import { writeHumanTranslations } from "../../../services/translation/write";
import { languageIdOf } from "./request-language";
import {
  buildUntranslatedOpportunityQuery,
  TRANSLATED_INFO_TYPES,
} from "./untranslated-opportunity-query";

const OPPORTUNITY_FIELDS = [
  ...translatedEntities[EntityTableName.OPPORTUNITY].fields,
];

export async function translateOpportunities(
  fastify: FastifyInstance,
  opportunities: Opportunity[],
  lang: Lang,
): Promise<void> {
  if (opportunities.length === 0) {
    return;
  }
  await fastify.translation.resolve(
    dataSource.manager,
    EntityTableName.OPPORTUNITY,
    opportunities,
    OPPORTUNITY_FIELDS,
    lang,
  );
}

export function translatedOpportunityFields(
  opportunity: Pick<Opportunity, "title" | "info" | "type">,
): Pick<Opportunity, "title" | "info"> {
  return {
    title: opportunity.title,
    info: TRANSLATED_INFO_TYPES.includes(opportunity.type)
      ? opportunity.info
      : null,
  };
}

export async function queueOpportunityTranslation(
  manager: EntityManager,
  opportunity: Pick<
    Opportunity,
    "id" | "title" | "info" | "type" | "originalLanguageId"
  >,
): Promise<void> {
  await enqueue(
    manager,
    EntityTableName.OPPORTUNITY,
    opportunity,
    translatedOpportunityFields(opportunity),
  );
}

export async function promoteEditOverGuessedOriginal(
  manager: EntityManager,
  opportunityId: number,
  effectiveType: OpportunityType,
  lang: Lang | null,
): Promise<boolean> {
  if (!lang) {
    return false;
  }
  const current = await manager.findOneByOrFail(Opportunity, {
    id: opportunityId,
  });
  const fields = translatedOpportunityFields({
    ...current,
    type: effectiveType,
  });
  if (languageHint([fields.title, fields.info].filter(Boolean).join("\n"))) {
    return false;
  }
  const withText = Object.entries(fields).filter(([, text]) =>
    sourceTextOf(text),
  );
  const humanRows = await manager.findBy(FieldTranslation, {
    opportunityId,
    languageId: await languageIdOf(manager, lang),
    origin: TranslationOrigin.HUMAN,
    status: TranslationStatus.DONE,
    fieldName: In(withText.map(([fieldName]) => fieldName)),
  });
  const coversAllText = withText.every(([fieldName, text]) =>
    humanRows.some(
      (row) =>
        row.fieldName === fieldName &&
        row.sourceHash === sourceHashOf(sourceTextOf(text)),
    ),
  );
  if (withText.length === 0 || !coversAllText) {
    return false;
  }
  await setOriginalLanguage(
    manager,
    EntityTableName.OPPORTUNITY,
    opportunityId,
    lang,
  );
  return true;
}

export async function divertTranslatedEdits(
  manager: EntityManager,
  opportunity: Pick<Opportunity, "id">,
  patch: Partial<Opportunity>,
  submitted: Pick<Partial<Opportunity>, "title" | "info">,
  effectiveType: OpportunityType,
  lang: Lang | null,
): Promise<number> {
  if (!lang) {
    return 0;
  }
  const current = await manager.findOneOrFail(Opportunity, {
    where: { id: opportunity.id },
    lock: { mode: "pessimistic_write" },
  });
  const fields: ("title" | "info")[] = TRANSLATED_INFO_TYPES.includes(
    effectiveType,
  )
    ? ["title", "info"]
    : ["title"];
  const written = await writeHumanTranslations(
    manager,
    EntityTableName.OPPORTUNITY,
    current,
    lang,
    Object.fromEntries(fields.map((field) => [field, submitted[field]])),
  );
  if (written === null) {
    return 0;
  }
  for (const field of fields) {
    if (submitted[field] !== undefined) {
      delete patch[field];
    }
  }
  return written;
}

const BACKFILL_LIMIT = 100;

export async function queueUntranslatedOpportunities(
  manager: EntityManager,
  limit = BACKFILL_LIMIT,
): Promise<number> {
  const opportunities = await buildUntranslatedOpportunityQuery(manager)
    .limit(limit)
    .getMany();
  for (const opportunity of opportunities) {
    await manager.transaction((transactionalManager) =>
      queueOpportunityTranslation(transactionalManager, opportunity),
    );
  }
  return opportunities.length;
}
