const QUOTE_HEADER =
  /^(On .+ wrote:|Am .+ schrieb .+:|-{2,} ?(Original Message|Ursprüngliche Nachricht|Forwarded message|Weitergeleitete Nachricht) ?-{2,}|_{10,})$/i;

export function withoutQuotedHistory(text: string): string {
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (QUOTE_HEADER.test(trimmed) || trimmed.startsWith(">")) {
      break;
    }
    kept.push(line);
  }
  const cut = kept.join("\n").trim();
  return cut || text.trim();
}
