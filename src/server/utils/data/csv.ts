import { Lang, toCsvCell } from "need4deed-sdk";

const quoteCsvCell = (value: string) =>
  /["\r\n,]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function formatCsvHours(hours: number, lang: Lang): string {
  const rounded = String(Math.round(hours * 100) / 100);
  return lang === Lang.DE ? rounded.replace(".", ",") : rounded;
}

export function toCsv(rows: string[][]): string {
  return rows
    .map((row) => row.map((cell) => quoteCsvCell(toCsvCell(cell))).join(","))
    .join("\n");
}
