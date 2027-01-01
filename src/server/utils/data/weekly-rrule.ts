import { ByDayCode, isByDayCode } from "../../../data/utils/by-day-code";

export function parseWeeklyRrule(
  rrule: string,
): { days: ByDayCode[]; interval: number } | null {
  const parts = new Map(
    rrule
      .split(";")
      .filter(Boolean)
      .map((part) => part.split("=") as [string, string]),
  );
  const days = (parts.get("BYDAY") ?? "").split(",");
  const interval = Number(parts.get("INTERVAL") ?? 1);
  if (
    parts.get("FREQ") !== "WEEKLY" ||
    !days.every(isByDayCode) ||
    !Number.isInteger(interval) ||
    interval < 1
  ) {
    return null;
  }
  return { days, interval };
}
