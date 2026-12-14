/**
 * A log-safe summary of a failed email send: the error class and SMTP codes
 * only. The raw message is left out because SMTP rejections quote the
 * recipient's address.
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
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Whether a public-form name is safe to echo into an email we send to an
 * unverified address: short, and without links, addresses or markup.
 */
export function isPlainPersonName(name: string | null | undefined): boolean {
  if (!name) {
    return false;
  }
  return name.length <= 100 && !/:\/\/|www\.|@|[<>]/i.test(name);
}
