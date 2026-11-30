import {
  ApiAvailability,
  joinCsvList,
  joinCsvPair,
  toCsvCell,
} from "need4deed-sdk";

const quoteCsvCell = (value: string) =>
  /["\r\n,]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function toCsv(rows: string[][]): string {
  return rows
    .map((row) => row.map((cell) => quoteCsvCell(toCsvCell(cell))).join(","))
    .join("\n");
}

export const joinCsvAvailability = (availability: ApiAvailability[]) =>
  joinCsvList(
    availability.map(({ day, daytime }) =>
      day ? joinCsvPair(day, String(daytime)) : String(daytime),
    ),
  );
