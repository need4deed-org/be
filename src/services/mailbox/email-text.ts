const ATTRIBUTION = /^(On|Am) .*\d.*\b(wrote|schrieb)\b.*:$/i;
const SEPARATOR =
  /^(-{2,} ?(Original Message|Ursprüngliche Nachricht|Forwarded message|Weitergeleitete Nachricht) ?-{2,}|_{10,})$/i;
const OUTLOOK_FROM = /^\*?(From|Von):\*? .+$/i;
const OUTLOOK_SENT = /^\*?(Sent|Gesendet|Date|Datum):\*? .+$/i;

const startsQuote = (line: string, next: string) =>
  line.startsWith(">") ||
  SEPARATOR.test(line) ||
  ATTRIBUTION.test(line) ||
  (/^(On|Am) /i.test(line) && ATTRIBUTION.test(`${line} ${next}`)) ||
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
