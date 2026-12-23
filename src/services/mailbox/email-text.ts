const MAX_HEADER_LENGTH = 300;
const SEPARATOR =
  /^(-{2,} ?(Original Message|Ursprüngliche Nachricht|Forwarded message|Weitergeleitete Nachricht) ?-{2,}|_{10,})$/i;
const OUTLOOK_FROM = /^\*?(From|Von):\*? /i;
const OUTLOOK_SENT = /^\*?(Sent|Gesendet|Date|Datum):\*? /i;

const isAttribution = (line: string) =>
  line.length <= MAX_HEADER_LENGTH &&
  /^(On|Am) /i.test(line) &&
  /\d/.test(line) &&
  /\b(wrote|schrieb)\b/i.test(line) &&
  line.endsWith(":");

const isWrappedAttribution = (line: string, next: string) =>
  /^(On|Am) /i.test(line) &&
  !/^(On|Am) /i.test(next) &&
  (`${line}${next}`.includes("@") || /^(wrote|schrieb):$/i.test(next)) &&
  isAttribution(`${line} ${next}`);

const startsQuote = (line: string, next: string) =>
  line.startsWith(">") ||
  (line.length <= MAX_HEADER_LENGTH && SEPARATOR.test(line)) ||
  isAttribution(line) ||
  isWrappedAttribution(line, next) ||
  (OUTLOOK_FROM.test(line) && OUTLOOK_SENT.test(next));

export function withoutQuotedHistory(text: string): string {
  const kept: string[] = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const raw = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (startsQuote(line, lines[index + 1] ?? "")) {
      break;
    }
    kept.push(raw[index]);
  }
  const cut = kept.join("\n").trim();
  return cut || text.trim();
}
