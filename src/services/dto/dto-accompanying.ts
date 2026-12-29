import { ApiOpportunityAccompanyingDetails, OptionById } from "need4deed-sdk";
import DealLanguage from "../../data/entity/m2m/deal-language";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import { formatAppointmentDateTime } from "../utils";
import { RESIDENTS_LANGUAGE_PURPOSES } from "./utils";

export function dtoOpportunityAccompanying(
  accompanying: Accompanying,
  onetimerDate?: Date,
  dealLanguage: DealLanguage[] = [],
  districtId?: number,
): ApiOpportunityAccompanyingDetails {
  const { appointmentDate, appointmentTime } =
    formatAppointmentDateTime(onetimerDate);

  return accompanying
    ? {
        appointmentAddress: accompanying.address,
        ...(appointmentDate ? { appointmentDate, appointmentTime } : {}),
        refugeeNumber: accompanying.phone,
        refugeeName: accompanying.name,
        appointmentLanguage: accompanying.languageToTranslate,
        refugeeLanguage: dealLanguage
          .filter(
            (pl) => pl && RESIDENTS_LANGUAGE_PURPOSES.includes(pl.purpose),
          )
          .map((pl): OptionById => ({ id: pl.language.id })),
        ...(accompanying.postcode?.value
          ? { appointmentPostcode: accompanying.postcode.value }
          : {}),
        ...(districtId ? { appointmentDistrict: { id: districtId } } : {}),
      }
    : {};
}
