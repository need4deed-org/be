import { EmailTemplateName, Lang } from "need4deed-sdk";
import { emailFromNotify, urlApp } from "../../../config/constants";
import { AGENT_ACCESS_BUILTIN as BUILTIN } from "../builtin-content";
import {
  renderEmail,
  resolveLocale,
  resolveManifestLabel,
} from "../email-template";
import { EMAIL_TEMPLATES, EmailTemplateVars } from "../email-templates";
import type { EmailTransport } from "../types";
import { neutralizeBraces } from "./email-tagged";

const { loader } = EMAIL_TEMPLATES[EmailTemplateName.AGENT_ACCESS];

export function resetAgentAccessTemplateCache(): void {
  loader.resetCache();
}

export interface EmailAgentAccessInput {
  recipient: { email: string; name?: string; language?: string };
  agentTitle: string;
}

export async function sendEmailAgentAccess(
  email: EmailTransport,
  { recipient, agentTitle }: EmailAgentAccessInput,
): Promise<void> {
  if (!recipient.email) {
    throw new Error("sendEmailAgentAccess: missing recipient email");
  }

  const manifest = await loader.load();
  const {
    subject,
    text: body,
    html,
  } = renderEmail(
    manifest,
    BUILTIN,
    {
      recipientName: recipient.name
        ? neutralizeBraces(recipient.name)
        : resolveManifestLabel(manifest, BUILTIN, "noName"),
      agentTitle: neutralizeBraces(agentTitle),
      link: {
        [Lang.EN]: `${urlApp}/${Lang.EN}/dashboard`,
        [Lang.DE]: `${urlApp}/${Lang.DE}/dashboard`,
      },
    } satisfies EmailTemplateVars<EmailTemplateName.AGENT_ACCESS>,
    resolveLocale(recipient.language),
    { escapeHtmlValues: true },
  );

  await email.send({
    to: recipient.email,
    from: emailFromNotify,
    subject,
    ...(body !== undefined ? { text: body } : {}),
    ...(html !== undefined ? { html } : {}),
  });
}
