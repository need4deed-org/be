import { EmailTemplateName } from "need4deed-sdk";
import { emailFromContact, emailFromNotify } from "../../../config/constants";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import { getOpportunityRepresentativePerson } from "../../../data/utils";
import { formatOnetimerDate, getLanguages } from "../../dto/utils";
import { ACCOMPANY_MATCH_BUILTIN as BUILTIN } from "../builtin-content";
import { renderEmailWithNote } from "../email-template";
import { EMAIL_TEMPLATES, EmailTemplateVars } from "../email-templates";
import { need4deedPrivacy } from "../need4deed-cc";
import { DEAL_LANGUAGE_LABELS, resolveOrAlert } from "../resolve-or-alert";
import type { EmailTransport } from "../types";

const { loader } = EMAIL_TEMPLATES[EmailTemplateName.ACCOMPANY_MATCH];

export function resetAccompanyMatchTemplateCache(): void {
  loader.resetCache();
}

function resolveContactSharing(
  shareContact: boolean,
  volunteerName: string,
  volunteerEmail: string,
  volunteerPhone: string,
): string {
  if (shareContact) {
    return `${volunteerName}s Kontaktdaten findest Du unten: ${volunteerEmail} ${volunteerPhone} Sollte es zur Terminabsage kommen, lass uns bitte wissen. Falls es zu einer kurzfristigen Absage kommt, kontaktiere ${volunteerName} gerne direkt. Gib bitte die Kontaktdaten des Sprachmittlers auf keinen Fall an die zu begleitende Person weiter.`;
  }
  return `Nach der Absprache mit ${volunteerName} dürfen wir Dir leider die Kontaktdaten nicht weitergeben. Sollte es zur Terminabsage kommen, lass uns bitte wissen. Für Fragen stehe ich Dir gerne zur Verfügung.`;
}

export async function sendEmailAccompanyMatch(
  email: EmailTransport,
  ov: OpportunityVolunteer,
  errorTransport: EmailTransport = email,
  emailNote?: string,
): Promise<void> {
  const contactPerson = getOpportunityRepresentativePerson(ov.opportunity);
  const contactPersonEmail = contactPerson?.email;
  if (!contactPersonEmail) {
    throw new Error(
      `sendEmailAccompanyMatch: missing contact email for opportunity ${ov.opportunityId}`,
    );
  }

  const volunteer = ov.volunteer;
  if (!volunteer?.person) {
    throw new Error(
      `sendEmailAccompanyMatch: missing volunteer or person relation for ov ${ov.id}`,
    );
  }
  if (!volunteer.deal) {
    throw new Error(
      `sendEmailAccompanyMatch: volunteer ${volunteer.id} has no deal relation`,
    );
  }

  const opportunity = ov.opportunity;
  const accompanying = opportunity.accompanying;

  const volunteerName = volunteer.person.name;
  const volunteerEmail = volunteer.person.email ?? "";
  const volunteerPhone = volunteer.person.phone ?? "";
  const contactpersonName = contactPerson.name;

  const volunteerLanguage = await resolveOrAlert(
    errorTransport,
    volunteer.deal?.dealLanguage ?? [],
    (dealLanguage) =>
      getLanguages(dealLanguage)
        .map((l) => l.title)
        .join(", "),
    "",
    `sendEmailAccompanyMatch, ov ${ov.id}`,
    DEAL_LANGUAGE_LABELS,
  );

  const clientName = accompanying?.name ?? "";
  const appointmentDate = formatOnetimerDate(opportunity.onetimer?.date);
  const appointmentDistrict =
    opportunity.district?.title ?? accompanying?.postcode?.value ?? "";

  const contactSharing = resolveContactSharing(
    volunteer.shareContact ?? true,
    volunteerName,
    volunteerEmail,
    volunteerPhone,
  );

  const { subject, text, html } = renderEmailWithNote(
    await loader.load(),
    BUILTIN,
    {
      contactpersonName,
      volunteerName,
      volunteerLanguage,
      clientName,
      appointmentDate,
      appointmentDistrict,
      volunteerEmail,
      volunteerPhone,
      contactSharing,
    } satisfies EmailTemplateVars<EmailTemplateName.ACCOMPANY_MATCH>,
    emailNote,
  );

  await email.send({
    to: contactPersonEmail,
    ...(await need4deedPrivacy(ov.volunteer, emailFromContact)),
    from: emailFromNotify,
    subject,
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
  });
}
