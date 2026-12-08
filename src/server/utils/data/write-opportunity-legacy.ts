import { Lang, OpportunityStatusType } from "need4deed-sdk";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import DealActivity from "../../../data/entity/m2m/deal-activity";
import DealDistrict from "../../../data/entity/m2m/deal-district";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import DealSkill from "../../../data/entity/m2m/deal-skill";
import DealTimeslot from "../../../data/entity/m2m/deal-timeslot";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Onetimer from "../../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { languageHint } from "../../../services/translation/language-hint";
import { createAddress } from "./address";
import { impliesAgentSearching, setAgentSearching } from "./agent";
import { languageIdOf } from "./request-language";
import {
  queueOpportunityTranslation,
  translatedOpportunityFields,
} from "./translate-opportunities";

export async function writeOpportunityLegacy(
  opportunity: Opportunity,
  originalLanguage: Lang = Lang.DE,
): Promise<number> {
  await dataSource.manager.transaction(async (transactionalEntityManager) => {
    const opportunityRepository =
      transactionalEntityManager.getRepository(Opportunity);
    const dealRepository = transactionalEntityManager.getRepository(Deal);
    const dealActivityRepository =
      transactionalEntityManager.getRepository(DealActivity);
    const dealSkillRepository =
      transactionalEntityManager.getRepository(DealSkill);
    const dealLanguageRepository =
      transactionalEntityManager.getRepository(DealLanguage);
    const dealTimeslotRepository =
      transactionalEntityManager.getRepository(DealTimeslot);
    const dealDistrictRepository =
      transactionalEntityManager.getRepository(DealDistrict);
    const accompanyingRepository =
      transactionalEntityManager.getRepository(Accompanying);
    const onetimerRepository =
      transactionalEntityManager.getRepository(Onetimer);

    await dealRepository.save(opportunity.deal);

    for (const dealActivity of opportunity.deal.dealActivity) {
      dealActivity.dealId = opportunity.deal.id;
    }
    await dealActivityRepository.save(opportunity.deal.dealActivity);

    for (const dealSkill of opportunity.deal.dealSkill) {
      dealSkill.dealId = opportunity.deal.id;
    }
    await dealSkillRepository.save(opportunity.deal.dealSkill);

    for (const dealLanguage of opportunity.deal.dealLanguage) {
      dealLanguage.dealId = opportunity.deal.id;
    }
    await dealLanguageRepository.save(opportunity.deal.dealLanguage);

    for (const dealTimeslot of opportunity.deal.dealTimeslot) {
      dealTimeslot.dealId = opportunity.deal.id;
    }
    await dealTimeslotRepository.save(opportunity.deal.dealTimeslot);

    for (const dealDistrict of opportunity.deal.dealDistrict) {
      dealDistrict.dealId = opportunity.deal.id;
    }
    await dealDistrictRepository.save(opportunity.deal.dealDistrict);

    if (opportunity.accompanying) {
      await accompanyingRepository.save(opportunity.accompanying);
    }

    if (opportunity.onetimer) {
      await onetimerRepository.save(opportunity.onetimer);
    }

    if (opportunity.address) {
      const { street, city, postcodeId } = opportunity.address;
      opportunity.address =
        (await createAddress(
          { street, city },
          { id: postcodeId },
          transactionalEntityManager,
        )) ?? undefined;
    }

    const { title, info } = translatedOpportunityFields(opportunity);
    opportunity.originalLanguageId = await languageIdOf(
      transactionalEntityManager,
      languageHint([title, info].filter(Boolean).join("\n")) ??
        originalLanguage,
    );
    await opportunityRepository.save(opportunity);
    await queueOpportunityTranslation(transactionalEntityManager, opportunity);

    if (
      opportunity.agentId &&
      impliesAgentSearching(opportunity.status ?? OpportunityStatusType.NEW)
    ) {
      await setAgentSearching(opportunity.agentId, transactionalEntityManager);
    }
  });

  return opportunity.id;
}
