const QUOTE_HEADER =
  /^(On .+ wrote:|Am .+ schrieb .+:|-{2,} ?(Original Message|Ursprüngliche Nachricht|Forwarded message|Weitergeleitete Nachricht) ?-{2,}|_{10,})$/i;

const TWO_LINE_QUOTE_HEADERS: [RegExp, RegExp][] = [
  [/^(On|Am) .+$/, /(wrote|schrieb .*):$/i],
  [/^\*?(From|Von):\*? .+$/i, /^\*?(Sent|Gesendet|Date|Datum):\*? .+$/i],
];

export function withoutQuotedHistory(text: string): string {
  const kept: string[] = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const next = lines[index + 1]?.trim() ?? "";
    if (
      QUOTE_HEADER.test(trimmed) ||
      trimmed.startsWith(">") ||
      TWO_LINE_QUOTE_HEADERS.some(
        ([first, second]) => first.test(trimmed) && second.test(next),
      )
    ) {
      break;
    }
    kept.push(line);
  }
  const cut = kept.join("\n").trim();
  return cut || text.trim();
}
