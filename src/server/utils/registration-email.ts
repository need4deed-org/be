import { isEmail } from "class-validator";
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

// One word of letters/marks, apostrophes and hyphens, with at least one letter.
const FIRST_NAME = /^(?=.*\p{L})[\p{L}\p{M}'’-]{1,30}$/u;

/**
 * The name to greet in an email sent to an unverified address from a public
 * form: the first word of the submitted name when it is a plain first name,
 * else a generic greeting. One plain word can't carry a message, so the form
 * can't be used to send arbitrary text to arbitrary inboxes.
 */
export function greetingName(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0] ?? "";
  return FIRST_NAME.test(first) ? first : GENERIC_VOLUNTEER_NAME;
}

/**
 * A single, valid, normalized (trimmed, lowercased) email address, or
 * undefined: lists like "a@x.org, b@y.org" and junk like "keine" are rejected.
 */
export function normalizedSingleEmail(
  email: string | null | undefined,
): string | undefined {
  const normalized = email?.trim().toLowerCase();
  return normalized && isEmail(normalized) ? normalized : undefined;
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
