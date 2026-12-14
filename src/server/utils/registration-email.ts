import { isEmail } from "class-validator";

const EMAIL_ADDRESS = /[^\s<>@"']+@[^\s<>@"']+/g;

/**
 * A log-safe summary of a failed email send: error class, SMTP codes and the
 * message with email addresses redacted (SMTP rejections quote the recipient).
 */
export function emailErrorSummary(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error).replace(EMAIL_ADDRESS, "<address>");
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

// One word of letters (each with at most two combining marks), apostrophes
// and hyphens, with at least one letter.
const FIRST_NAME = /^(?=.*\p{L})(?:[\p{L}'’-]\p{M}{0,2}){1,30}$/u;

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
 * The submitted email trimmed, when it is a single valid address, else
 * undefined: lists like "a@x.org, b@y.org" and junk like "keine" are rejected.
 * Case is kept (local parts may be case-sensitive); lookups ignore it.
 */
export function singleValidEmail(
  email: string | null | undefined,
): string | undefined {
  const trimmed = email?.trim();
  return trimmed && isEmail(trimmed) ? trimmed : undefined;
}
