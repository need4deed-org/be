import { DocumentStatusType, EmailTemplateName, Lang } from "need4deed-sdk";
import {
  emailFromContact,
  emailFromNotify,
  emailFromVolunteer,
} from "../../../config/constants";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import { getOpportunityRepresentativePerson } from "../../../data/utils";
import { serializeAddress } from "../../dto/dto-address";
import {
  formatScheduleDe,
  getLanguages,
  getOptionItems,
} from "../../dto/utils";
import { INTRODUCTION_BUILTIN as BUILTIN } from "../builtin-content";
import { renderEmailWithNote } from "../email-template";
import { EMAIL_TEMPLATES, EmailTemplateVars } from "../email-templates";
import { need4deedPrivacy } from "../need4deed-cc";
import { opportunityTitleIn } from "../opportunity-title";
import { DEAL_LANGUAGE_LABELS, resolveOrAlert } from "../resolve-or-alert";
import { resolveScheduleOrAlert } from "../resolve-schedule-or-alert";
import type { EmailTransport } from "../types";

const { loader } = EMAIL_TEMPLATES[EmailTemplateName.INTRODUCTION];

export function resetIntroductionTemplateCache(): void {
  loader.resetCache();
}

function resolveStatmentOnCertificates(
  statusCGC: DocumentStatusType,
  statusVaccination: DocumentStatusType,
): string {
  const cgcReceived = statusCGC === DocumentStatusType.YES;
  const cgcApplied = statusCGC === DocumentStatusType.APPLIED_N4D;
  const cgcNotYetApplied = statusCGC === DocumentStatusType.NO;
  const vaccinationYes = statusVaccination === DocumentStatusType.YES;

  if (cgcReceived && vaccinationYes) {
    return "Das erweiterte Führungszeugnis sowie der Masernschutznachweis liegen vor.";
  }
  if (cgcReceived && !vaccinationYes) {
    return "Das erweiterte Führungszeugnis liegt vor.";
  }
  if (cgcApplied && vaccinationYes) {
    return "Das erweiterte Führungszeugnis haben wir bereits beantragt. Der Masernschutznachweis liegt vor.";
  }
  if (cgcApplied && !vaccinationYes) {
    return "Das erweiterte Führungszeugnis haben wir bereits beantragt.";
  }
  if (cgcNotYetApplied && vaccinationYes) {
    return "Das erweiterte Führungszeugnis beantragen wir sofort. Der Masernschutznachweis liegt vor.";
  }
  if (cgcNotYetApplied) {
    return "Das erweiterte Führungszeugnis beantragen wir sofort.";
  }
  return "";
}

function cleanAddressField(value: string | null | undefined): string {
  return value?.normalize("NFC").replace(/\s+/g, " ").trim() ?? "";
}

function cleanAddress(address: Address | null | undefined): string {
  if (!address) {
    return "";
  }
  return serializeAddress(
    new Address({
      street: cleanAddressField(address.street),
      city: cleanAddressField(address.city),
      postcode: new Postcode({
        value: cleanAddressField(address.postcode?.value),
      }),
    }),
  );
}

export async function sendEmailIntroduction(
  email: EmailTransport,
  ov: OpportunityVolunteer,
  errorTransport: EmailTransport = email,
  emailNote?: string,
): Promise<void> {
  const volunteerEmail = ov.volunteer?.person?.email;
  const contactPerson = getOpportunityRepresentativePerson(ov.opportunity);
  const contactPersonEmail = contactPerson?.email;

  if (!volunteerEmail || !contactPersonEmail) {
    throw new Error(
      `sendEmailIntroduction: missing email(s) for ov ${ov.id} (volunteer=${volunteerEmail}, contact=${contactPersonEmail})`,
    );
  }

  const volunteer = ov.volunteer;
  const opportunity = ov.opportunity;

  const volunteerName = volunteer.person.name;
  const contactpersonName = contactPerson.name;
  const volunteeringopportunityName = await opportunityTitleIn(
    opportunity,
    Lang.DE,
  );

  const volunteerLanguage = await resolveOrAlert(
    errorTransport,
    volunteer.deal?.dealLanguage ?? [],
    (dealLanguage) =>
      getLanguages(dealLanguage)
        .map((l) => l.title)
        .join(", "),
    "",
    `sendEmailIntroduction, ov ${ov.id}`,
    DEAL_LANGUAGE_LABELS,
  );

  const volunteerSkills = await resolveOrAlert(
    errorTransport,
    volunteer.deal?.dealSkill ?? [],
    (dealSkill) =>
      getOptionItems(dealSkill, "skill")
        .map((s) => s.title)
        .join(", "),
    "",
    `sendEmailIntroduction, ov ${ov.id}`,
    {
      dataLabel: "dealSkill data",
      fieldLabel: "the volunteer's skills",
      rowsLabel: "dealSkill rows",
    },
  );

  const volSchedule = await resolveScheduleOrAlert(
    errorTransport,
    volunteer.deal?.dealTimeslot ?? [],
    formatScheduleDe,
    "wird noch abgestimmt",
    `sendEmailIntroduction, ov ${ov.id}`,
  );

  const agentAddress = cleanAddress(opportunity.agent?.address);
  const agentTitle = opportunity.agent?.title ?? "";
  const ownAddress = cleanAddress(opportunity.address);
  const opportunityAddress =
    ownAddress &&
    ownAddress.toLocaleUpperCase("de") !== agentAddress.toLocaleUpperCase("de")
      ? `\nEinsatzort: ${ownAddress}`
      : "";

  const statmentOnCertificates = resolveStatmentOnCertificates(
    volunteer.statusCGC,
    volunteer.statusVaccination,
  );

  const { subject, text, html } = renderEmailWithNote(
    await loader.load(),
    BUILTIN,
    {
      contactpersonName,
      volunteerName,
      volunteeringopportunityName,
      volunteerSkills,
      volunteerSkillsSentence: volunteerSkills
        ? ` Fähigkeiten, die für diese ehrenamtliche Tätigkeit nützlich sein können: ${volunteerSkills}.`
        : "",
      volSchedule,
      volunteerLanguage,
      volunteerEmail,
      volunteerPhone: volunteer.person.phone ?? "",
      contactpersonEmail: contactPersonEmail,
      contactpersonPhone: contactPerson.phone ?? "",
      agentAddress,
      agentTitle,
      opportunityAddress,
      statmentOnCertificates,
    } satisfies EmailTemplateVars<EmailTemplateName.INTRODUCTION>,
    emailNote,
  );

  await email.send({
    to: [volunteerEmail, contactPersonEmail],
    ...(await need4deedPrivacy(ov.volunteer, [
      emailFromContact,
      emailFromVolunteer,
    ])),
    from: emailFromNotify,
    subject,
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
  });
}
