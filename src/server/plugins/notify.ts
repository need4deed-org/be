import { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { errorEmailRecipient, TRUTHY } from "../../config/constants";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import User from "../../data/entity/user.entity";
import logger from "../../logger";
import {
  CgcApplicationEmailInput,
  CRON_EMAIL_DRY_RUN,
  CRON_EMAIL_SENT,
  DryRunEmailTransport,
  DryRunSlackTransport,
  EmailAgentAccessInput,
  EmailCommunicationReminderInput,
  EmailMessage,
  EmailSuggestionRequestInput,
  EmailTaggedInput,
  EmailTransport,
  RegistrationEmailRecipient,
  sendActivity,
  sendArrival,
  sendEmailAccompanyMatch,
  sendEmailAccompanyMatchVolunteer,
  sendEmailAccompanyNotFound,
  sendEmailAgentAccess,
  sendEmailCgcApplication,
  sendEmailCommunicationReminder,
  sendEmailIntroduction,
  sendEmailNewAccompanying,
  sendEmailNewRegular,
  sendEmailPostMatchCheckup,
  sendEmailRegistration,
  sendEmailRegularUpdate,
  sendEmailStale,
  sendEmailSuggestion,
  sendEmailSuggestionAccompanying,
  sendEmailSuggestionRequest,
  sendEmailTagged,
  sendEmailVerification,
  sendOpsAlert,
  sendPasswordReset,
  sendTagged,
  SlackChannel,
  SlackEmailTransport,
  SlackTransport,
  SlackWebhookTransport,
  SmtpEmailTransport,
  TaggedInput,
  ValidatingEmailTransport,
} from "../../services/notify";
import { Env, firstEnvValue } from "../utils";

type MatchEmail = (
  ov: OpportunityVolunteer,
  emailNote?: string,
) => Promise<void>;

interface NotifyService {
  emailVerification(user: User, ownerAgentId?: number): Promise<void>;
  passwordReset(user: User): Promise<void>;
  opsAlert(text: string): Promise<void>;
  arrival(text: string): Promise<void>;
  activity(text: string): Promise<void>;
  tagged(input: TaggedInput): Promise<void>;
  emailSuggestion: MatchEmail;
  emailSuggestionAccompanying: MatchEmail;
  emailIntroduction: MatchEmail;
  emailAccompanyMatch: MatchEmail;
  emailAccompanyMatchVolunteer: MatchEmail;
  emailNewRegular(opportunity: Opportunity): Promise<void>;
  emailNewAccompanying(opportunity: Opportunity): Promise<void>;
  emailRegistration(volunteer: RegistrationEmailRecipient): Promise<void>;
  emailTagged(input: EmailTaggedInput): Promise<void>;
  emailAgentAccess(input: EmailAgentAccessInput): Promise<void>;
  emailSuggestionRequest(input: EmailSuggestionRequestInput): Promise<void>;
  emailCgcApplication(input: CgcApplicationEmailInput): Promise<void>;
  emailFreeText(msg: EmailMessage): Promise<void>;
  isFreeTextEmailConfigured(): boolean;
}

export type EmailDelivery = "sent" | "dry-run";

interface CronNotifyService {
  emailStale(ov: OpportunityVolunteer): Promise<void>;
  emailPostMatchCheckup(ov: OpportunityVolunteer): Promise<void>;
  emailAccompanyNotFound(opportunity: Opportunity): Promise<EmailDelivery>;
  emailRegularUpdate(opportunity: Opportunity): Promise<void>;
  emailCommunicationReminder(
    input: EmailCommunicationReminderInput,
  ): Promise<void>;
}

declare module "fastify" {
  interface FastifyInstance {
    notify: NotifyService;
    cronNotify: CronNotifyService;
  }
}

export function dryRunEnvNames(transportKey: string): string[] {
  return [`NOTIFY_${transportKey}_DRY_RUN`, "NOTIFY_DRY_RUN"];
}

export function isDryRun(
  transportKey: string,
  env: Env = process.env,
): boolean {
  const value = firstEnvValue(env, dryRunEnvNames(transportKey));
  return value === undefined
    ? env.NODE_ENV !== "production"
    : TRUTHY.has(value);
}

function buildVerifyEmailTransport(): EmailTransport {
  const smtp = new SmtpEmailTransport({
    host: process.env.SMTP_HOST ?? "mail.infomaniak.com",
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER ?? "",
    password: process.env.SMTP_PASS ?? "",
  });
  const deliverable = isDryRun("EMAIL") ? new DryRunEmailTransport(smtp) : smtp;
  return new ValidatingEmailTransport(deliverable, smtp, errorEmailRecipient);
}

function buildNotifyEmailTransport(): {
  validating: (rejectSuspended?: boolean) => EmailTransport;
  raw: EmailTransport;
} {
  const smtp = new SmtpEmailTransport({
    host: process.env.SMTP_NOTIFY_HOST ?? "mail.infomaniak.com",
    port: Number(process.env.SMTP_NOTIFY_PORT ?? 587),
    user: process.env.SMTP_NOTIFY_USER ?? "",
    password: process.env.SMTP_NOTIFY_PASS ?? "",
    from: process.env.EMAIL_FROM_NOTIFY ?? "",
  });
  const deliverable = isDryRun("EMAIL") ? new DryRunEmailTransport(smtp) : smtp;
  return {
    validating: (rejectSuspended = false) =>
      new ValidatingEmailTransport(
        deliverable,
        smtp,
        errorEmailRecipient,
        rejectSuspended,
      ),
    raw: smtp,
  };
}

const ACTIVITY_CHANNEL_NAME = "#n4d-be-activity";

const SLACK_WEBHOOK_ENV: Record<SlackChannel, string> = {
  ops: "SLACK_OPS_WEBHOOK_URL",
  arrivals: "SLACK_ARRIVALS_WEBHOOK_URL",
  activity: "SLACK_ACTIVITY_WEBHOOK_URL",
};

const slackChannels = Object.keys(SLACK_WEBHOOK_ENV) as SlackChannel[];

export function slackWebhookUrls(
  env: Env = process.env,
): Partial<Record<SlackChannel, string>> {
  const urls: Partial<Record<SlackChannel, string>> = {};
  for (const channel of slackChannels) {
    const url = env[SLACK_WEBHOOK_ENV[channel]];
    if (url) {
      urls[channel] = url;
    }
  }
  return urls;
}

export function slackWebhookWarnings(env: Env = process.env): string[] {
  if (isDryRun("SLACK", env)) {
    return [];
  }
  return slackChannels
    .filter((channel) => !env[SLACK_WEBHOOK_ENV[channel]])
    .map(
      (channel) =>
        `notify: ${SLACK_WEBHOOK_ENV[channel]} unset — ${channel} Slack notices are dropped`,
    );
}

function buildSlackTransport(): SlackTransport | undefined {
  if (isDryRun("SLACK")) {
    return new DryRunSlackTransport();
  }

  const urls = slackWebhookUrls();
  if (Object.keys(urls).length === 0) {
    return undefined;
  }
  return new SlackWebhookTransport(urls);
}

export function cronSlackTransport(
  slack: SlackTransport | undefined,
  env: Env = process.env,
): SlackTransport | undefined {
  return slack && (isDryRun("SLACK", env) || slackWebhookUrls(env).activity)
    ? slack
    : undefined;
}

export function buildCronEmailTransport(
  cronSlack: SlackTransport | undefined,
  header?: string,
): EmailTransport {
  return cronSlack
    ? new SlackEmailTransport(cronSlack, header)
    : { send: async () => {} };
}

export function emailedCronHeader(env: Env = process.env): string {
  return isDryRun("EMAIL", env) ? CRON_EMAIL_DRY_RUN : CRON_EMAIL_SENT;
}

export function emailThenRecord(
  email: EmailTransport,
  record: EmailTransport,
): EmailTransport {
  return {
    send: async (msg) => {
      await email.send(msg);
      await record.send(msg).catch((err) => {
        logger.error(
          `notify: email sent but not posted to ${ACTIVITY_CHANNEL_NAME}: ${err}`,
        );
      });
    },
  };
}

async function notifyPlugin(fastify: FastifyInstance) {
  const emailVerify = buildVerifyEmailTransport();
  const { validating: validatingNotify, raw: emailNotifyRaw } =
    buildNotifyEmailTransport();
  const emailNotify = validatingNotify();
  const emailNotifyRejecting = validatingNotify(true);
  const slack = buildSlackTransport();
  slackWebhookWarnings().forEach((warning) => logger.warn(warning));
  const matchEmail =
    (send: typeof sendEmailSuggestion): MatchEmail =>
    (ov, emailNote) =>
      send(
        emailNote ? emailNotifyRejecting : emailNotify,
        ov,
        emailNotifyRaw,
        emailNote,
      );

  fastify.decorate("notify", {
    emailVerification: (user: User, ownerAgentId?: number) =>
      sendEmailVerification(
        { email: emailVerify, jwt: fastify.jwt },
        user,
        ownerAgentId,
      ),
    passwordReset: (user: User) =>
      sendPasswordReset({ email: emailVerify, jwt: fastify.jwt }, user),
    opsAlert: (text: string) => sendOpsAlert({ slack }, text),
    arrival: (text: string) => sendArrival({ slack }, text),
    activity: (text: string) => sendActivity({ slack }, text),
    tagged: (input: TaggedInput) => sendTagged({ slack }, input),
    emailSuggestion: matchEmail(sendEmailSuggestion),
    emailSuggestionAccompanying: matchEmail(sendEmailSuggestionAccompanying),
    emailIntroduction: matchEmail(sendEmailIntroduction),
    emailAccompanyMatch: matchEmail(sendEmailAccompanyMatch),
    emailAccompanyMatchVolunteer: matchEmail(sendEmailAccompanyMatchVolunteer),
    emailNewRegular: (opportunity: Opportunity) =>
      sendEmailNewRegular(emailNotify, opportunity),
    emailNewAccompanying: (opportunity: Opportunity) =>
      sendEmailNewAccompanying(emailNotify, opportunity, emailNotifyRaw),
    emailRegistration: (volunteer: RegistrationEmailRecipient) =>
      sendEmailRegistration(emailNotify, volunteer),
    emailTagged: (input: EmailTaggedInput) =>
      sendEmailTagged(emailNotify, input),
    emailAgentAccess: (input: EmailAgentAccessInput) =>
      sendEmailAgentAccess(emailNotify, input),
    emailSuggestionRequest: (input: EmailSuggestionRequestInput) =>
      sendEmailSuggestionRequest(emailNotify, input),
    emailCgcApplication: (input: CgcApplicationEmailInput) =>
      sendEmailCgcApplication(emailNotifyRejecting, input),
    emailFreeText: (msg: EmailMessage) => emailNotifyRejecting.send(msg),
    isFreeTextEmailConfigured: () =>
      isDryRun("EMAIL") ||
      Boolean(process.env.SMTP_NOTIFY_USER && process.env.SMTP_NOTIFY_PASS),
  });

  const cronSlack = cronSlackTransport(slack);
  const emailDelivery: EmailDelivery = isDryRun("EMAIL") ? "dry-run" : "sent";
  const cronEmail = buildCronEmailTransport(cronSlack);
  const cronEmailSent = emailThenRecord(
    validatingNotify(true),
    buildCronEmailTransport(cronSlack, emailedCronHeader()),
  );
  fastify.decorate("cronNotify", {
    emailStale: (ov: OpportunityVolunteer) => sendEmailStale(cronEmail, ov),
    emailPostMatchCheckup: (ov: OpportunityVolunteer) =>
      sendEmailPostMatchCheckup(cronEmail, ov),
    emailAccompanyNotFound: async (opportunity: Opportunity) => {
      await sendEmailAccompanyNotFound(cronEmailSent, opportunity);
      return emailDelivery;
    },
    emailRegularUpdate: (opportunity: Opportunity) =>
      sendEmailRegularUpdate(cronEmail, opportunity),
    emailCommunicationReminder: (input: EmailCommunicationReminderInput) =>
      sendEmailCommunicationReminder(emailNotify, input),
  });
}

export default fp(notifyPlugin, {
  name: "notify",
  dependencies: ["jwt-auth-plugin"],
});
