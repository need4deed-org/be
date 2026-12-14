import type { EntityManager } from "typeorm";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";

const EMAIL_ADDRESS = /[^\s<>@"']+@[^\s<>@"']+/g;

/**
 * A log-safe summary of a failed email send: error class, SMTP codes and the
 * message with email addresses redacted (SMTP rejections quote the recipient).
 */
export function emailErrorSummary(error: unknown): string {
  if (!(error instanceof Error)) {
    return "unknown error";
  }
  const { code, responseCode } = error as Error & {
    code?: unknown;
    responseCode?: unknown;
  };
  return [
    error.name,
    code !== undefined ? `code=${String(code)}` : undefined,
    responseCode !== undefined
      ? `responseCode=${String(responseCode)}`
      : undefined,
    error.message.replace(EMAIL_ADDRESS, "<address>"),
  ]
    .filter(Boolean)
    .join(" ");
}

export const GENERIC_VOLUNTEER_NAME = "Volunteer";

// Words of letters/marks, apostrophes and hyphens; a dot only ends a word
// ("Dr. Müller"), so nothing domain-shaped ("evil.com") or entity-encoded
// ("&#58;") gets through.
const PLAIN_NAME = /^[\p{L}\p{M}'’-]+\.?(?: +[\p{L}\p{M}'’-]+\.?)*$/u;

/**
 * The name to put into an email sent to an unverified address from a public
 * form: the submitted name when it is a plain personal name, else a generic
 * greeting, so the form can't carry arbitrary text to arbitrary inboxes.
 */
export function plainPersonNameOrGeneric(
  name: string | null | undefined,
): string {
  const trimmed = name?.trim().replace(/\s+/g, " ") ?? "";
  return trimmed.length > 0 && trimmed.length <= 100 && PLAIN_NAME.test(trimmed)
    ? trimmed
    : GENERIC_VOLUNTEER_NAME;
}

/**
 * Whether a volunteer with this email already exists, ignoring case and
 * surrounding spaces, NGO-owned volunteers included.
 */
export async function isKnownVolunteerEmail(
  manager: EntityManager,
  email: string,
): Promise<boolean> {
  return manager
    .getRepository(Volunteer)
    .createQueryBuilder("volunteer")
    .innerJoin("volunteer.person", "person")
    .where("LOWER(TRIM(person.email)) = LOWER(TRIM(:email))", { email })
    .getExists();
}
