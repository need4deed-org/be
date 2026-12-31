import { ApiActivityLogEntry, ApiActivityLogGet } from "need4deed-sdk";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";

export function dtoActivityLogEntry(log: ActivityLog): ApiActivityLogEntry {
  return {
    id: log.id,
    date: log.date,
    hours: log.hours,
    source: log.source,
    skippedAt: log.skippedAt ?? null,
    createdByUserId: log.createdById ?? null,
    updatedByUserId: log.updatedById ?? null,
  };
}

export function dtoActivityLogGet(logs: ActivityLog[]): ApiActivityLogGet {
  const data = logs.map(dtoActivityLogEntry);
  const counted = logs.filter((l) => !l.skippedAt);
  const totalHours =
    Math.round(counted.reduce((sum, l) => sum + l.hours, 0) * 100) / 100;
  return { data, totalHours, count: data.length };
}
