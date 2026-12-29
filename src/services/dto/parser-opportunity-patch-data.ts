import {
  ApiOpportunityPatch,
  LangPurpose,
  OPPORTUNITY_DESCRIPTION_MAX_LENGTH,
  OPPORTUNITY_TITLE_MAX_LENGTH,
  OpportunityType,
} from "need4deed-sdk";
import { In, Repository } from "typeorm";
import { BadRequestError } from "../../config";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Agent from "../../data/entity/opportunity/agent.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import Language from "../../data/entity/profile/language.entity";
import { DataId } from "../../server/types";
import { getEmptyPropsNull } from "../../server/utils/common";
import { assertMaxTextLength, getDateObj } from "../utils";
import {
  dealLanguageKey,
  MAIN_COMMUNICATION_ISO_CODES,
  RESIDENTS_LANGUAGE_PURPOSES,
} from "./utils";

type LanguagePatchItem = { id: number | string; purpose: LangPurpose };
export type LanguagePatch = {
  purposes: LangPurpose[];
  items: LanguagePatchItem[];
};

export function assertOpportunityTextLengths(
  patch: Partial<Opportunity>,
  current: Opportunity,
) {
  assertMaxTextLength(
    "title",
    patch.title,
    [current.title],
    OPPORTUNITY_TITLE_MAX_LENGTH,
  );
  for (const description of [patch.info, patch.infoConfidential]) {
    assertMaxTextLength(
      "description",
      description,
      [current.info, current.infoConfidential],
      OPPORTUNITY_DESCRIPTION_MAX_LENGTH,
    );
  }
}

export async function assertValidMainCommunicationLanguages(
  languagesMain: { id: number | string }[] | undefined,
  languageRepository: Repository<Language>,
): Promise<void> {
  if (!languagesMain?.length) {
    return;
  }
  const ids = [...new Set(languagesMain.map(({ id }) => Number(id)))];
  const languages = await languageRepository.findBy({ id: In(ids) });
  if (languages.length !== ids.length) {
    throw new BadRequestError(
      "Main communication language must be German, English, or both.",
    );
  }
  const isoCodes = new Set(languages.map((l) => l.isoCode));
  const isOnlyGermanOrEnglish = [...isoCodes].every((code) =>
    MAIN_COMMUNICATION_ISO_CODES.includes(code),
  );

  if (!isOnlyGermanOrEnglish) {
    throw new BadRequestError(
      "Main communication language must be German, English, or both.",
    );
  }
}

function dedupeLanguages(items: LanguagePatchItem[]): LanguagePatchItem[] {
  const seen = new Set<string>();
  return items.filter(({ id, purpose }) => {
    const key = dealLanguageKey(id, purpose);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function parseOpportunity(
  body: ApiOpportunityPatch,
  currentType?: OpportunityType,
) {
  if (!body) {
    throw new BadRequestError("invalid body for parseOpportunity.");
  }
  const accompanyingDetails = body.accompanyingDetails;
  const agentBody = body?.agent;
  return {
    ...getEmptyPropsNull({
      opportunity: {
        title: body.title,
        status: body.statusOpportunity,
        numberVolunteers: body.numberVolunteers,
        info: body.description as string | null | undefined,
        infoConfidential: body.description as string | null | undefined,
        type: body.opportunity_type,
      },
      agent:
        agentBody && agentBody.id === undefined
          ? ({
              title: agentBody.name,
            } as Partial<Agent>)
          : {},
      accompanying: accompanyingDetails
        ? ({
            address: accompanyingDetails.appointmentAddress,
            phone: accompanyingDetails.refugeeNumber,
            name: accompanyingDetails.refugeeName,
            languageToTranslate: accompanyingDetails.appointmentLanguage,
          } as Partial<Accompanying>)
        : {},
      onetimerDate: accompanyingDetails?.appointmentDate
        ? getDateObj(
            accompanyingDetails.appointmentDate,
            accompanyingDetails.appointmentTime || "00:00",
          )
        : undefined,
      skills: (body?.skills || []) as DataId[],
      activities: (body?.activities || []) as DataId[],
      schedule: (body.schedule || []) as DataId[],
    }),
    languages: parseLanguagePatch(body, currentType),
  };
}

function parseLanguagePatch(
  body: ApiOpportunityPatch,
  currentType?: OpportunityType,
): LanguagePatch | null {
  const { languagesMain, languagesResidents } = body;
  const refugeeLanguage = body.accompanyingDetails?.refugeeLanguage;
  const staysAccompanying =
    currentType === OpportunityType.ACCOMPANYING &&
    (body.opportunity_type ?? currentType) === currentType;
  const clearsResidentsInPlace = !!refugeeLanguage && staysAccompanying;
  const sendsResidents =
    !!languagesResidents || !!refugeeLanguage?.length || clearsResidentsInPlace;
  if (!languagesMain && !sendsResidents) {
    return null;
  }

  const withPurpose = (
    list: { id: number | string }[] | undefined,
    purpose: LangPurpose,
  ) => (list ?? []).map(({ id }) => ({ id, purpose }));

  return {
    purposes: [
      ...(languagesMain ? [LangPurpose.GENERAL] : []),
      ...(sendsResidents ? RESIDENTS_LANGUAGE_PURPOSES : []),
    ],
    items: dedupeLanguages([
      ...withPurpose(languagesMain, LangPurpose.GENERAL),
      ...withPurpose(languagesResidents, LangPurpose.RECIPIENT),
      ...withPurpose(refugeeLanguage, LangPurpose.RECIPIENT),
    ]),
  };
}
