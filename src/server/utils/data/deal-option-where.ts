import { FindOperator, Raw } from "typeorm";
import { BadRequestError } from "../../../config";

export type DealOption = "language" | "activity" | "skill" | "district";

const MAX_INT4 = 2147483647;

export function dealOptionIds(option: DealOption, value: unknown): number[] {
  const ids = [value ?? []]
    .flat()
    .map((id) => String(id).trim())
    .filter((id) => id !== "")
    .map(Number);
  if (ids.some((id) => !Number.isInteger(id) || id < 1 || id > MAX_INT4)) {
    throw new BadRequestError(`Invalid ${option} id`);
  }
  return [...new Set(ids)];
}

export function dealHasAnyOption(
  option: DealOption,
  ids: number[],
): FindOperator<unknown> {
  const param = `deal${option[0].toUpperCase()}${option.slice(1)}Ids`;
  return Raw(
    (column) =>
      `EXISTS (SELECT 1 FROM deal_${option} j WHERE j.deal_id = ${column} AND j.${option}_id = ANY(:${param}))`,
    { [param]: ids },
  );
}
