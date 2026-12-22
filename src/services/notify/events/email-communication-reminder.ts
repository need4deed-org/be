import { ContactType, EmailTemplateName, EntityTableName } from "need4deed-sdk";
import { emailFromNotify } from "../../../config/constants";
import {
  COMMUNICATION_REMINDER_BUILTIN as BUILTIN,
  type CommunicationReminderLabels,
} from "../builtin-content";
import {
  renderEmail,
  resolveLocale,
  resolveManifestLabel,
  type Manifest,
} from "../email-template";
import { EMAIL_TEMPLATES, EmailTemplateVars } from "../email-templates";
import type { EmailTransport } from "../types";
import { buildTaggedLink, neutralizeBraces } from "./email-tagged";

const { loader } = EMAIL_TEMPLATES[EmailTemplateName.COMMUNICATION_REMINDER];

export function resetCommunicationReminderTemplateCache(): void {
  loader.resetCache();
}

export interface EmailCommunicationReminderInput {
  recipient: { email: string; name?: string; language?: string };
  volunteerId: number;
  volunteerName: string;
  contactType: ContactType;
}

const CONTACT_LABEL: Record<ContactType, keyof CommunicationReminderLabels> = {
  [ContactType.CALL]: "called",
  [ContactType.TRIED_CALL]: "triedToCall",
  [ContactType.TEXT_EMAIL]: "textedOrEmailed",
  [ContactType.OTHER]: "other",
};

const resolveLabel = (
  manifest: Manifest | null,
  key: keyof CommunicationReminderLabels,
) => resolveManifestLabel(manifest, BUILTIN, key);

export async function sendEmailCommunicationReminder(
  email: EmailTransport,
  {
    recipient,
    volunteerId,
    volunteerName,
    contactType,
  }: EmailCommunicationReminderInput,
): Promise<void> {
  const manifest = await loader.load();
  const { subject, text, html } = renderEmail(
    manifest,
    BUILTIN,
    {
      recipientName: recipient.name
        ? neutralizeBraces(recipient.name)
        : resolveLabel(manifest, "noName"),
      volunteerName: neutralizeBraces(volunteerName),
      contact: resolveLabel(manifest, CONTACT_LABEL[contactType]),
      link: buildTaggedLink({
        kind: "comment",
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteerId,
      }),
    } satisfies EmailTemplateVars<EmailTemplateName.COMMUNICATION_REMINDER>,
    resolveLocale(recipient.language),
    { escapeHtmlValues: true },
  );

  await email.send({
    to: recipient.email,
    from: emailFromNotify,
    subject,
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
  });
}
