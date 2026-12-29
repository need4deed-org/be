import { ApiOpportunityAccompanyingDetails, OptionById } from "need4deed-sdk";
import DealLanguage from "../../data/entity/m2m/deal-language";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import { formatAppointmentDateTime } from "../utils";
import { residentsLanguages } from "./utils";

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
        refugeeLanguage: [
          ...new Set(
            residentsLanguages(dealLanguage).map((pl) => pl.language.id),
          ),
        ].map((id): OptionById => ({ id })),
        ...(accompanying.postcode?.value
          ? { appointmentPostcode: accompanying.postcode.value }
          : {}),
        ...(districtId ? { appointmentDistrict: { id: districtId } } : {}),
      }
    : {};
}
