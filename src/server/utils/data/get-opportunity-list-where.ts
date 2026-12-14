import { Lang, QueryParamsKeys } from "need4deed-sdk";
import { FindOptionsWhere } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { QuerystringOpportunityFiltering } from "../../types";
import {
  opportunityCommuteIdWhere,
  resolveCommuteFilter,
} from "./commute-where";
import { findOpportunityAvailabilityDealIds } from "./get-availability-deal-ids";
import {
  getOpportunityWhere,
  OpportunityAppointmentFilter,
} from "./get-opportunity-where";
import { andIntoWhere } from "./merge-into-where";
import { languageIdOf } from "./request-language";

export async function getOpportunityListWhere(
  filter: QuerystringOpportunityFiltering["filter"],
  lang: Lang,
  appointment?: OpportunityAppointmentFilter,
  searchComments: boolean | number[] = false,
): Promise<FindOptionsWhere<Opportunity> | FindOptionsWhere<Opportunity>[]> {
  const [searchLanguageId, availabilityDealIds, commute] = await Promise.all([
    filter?.search ? languageIdOf(dataSource.manager, lang) : undefined,
    findOpportunityAvailabilityDealIds(filter?.availability),
    resolveCommuteFilter(filter, QueryParamsKeys.COMMUTE_VOLUNTEER_ID),
  ]);
  const where = getOpportunityWhere(
    filter,
    appointment,
    searchLanguageId,
    availabilityDealIds,
    searchComments,
  );
  if (commute) {
    andIntoWhere(where, "id", opportunityCommuteIdWhere(commute));
  }
  return where;
}
