import { FindOperator, Raw } from "typeorm";
import { BadRequestError } from "../../../config";

export type DealOption = "language" | "activity" | "skill" | "district";

const OPTION_ID = /^[1-9][0-9]{0,8}$/;

export function dealOptionIds(option: DealOption, value: unknown): number[] {
  const ids = [value ?? []]
    .flat()
    .map(String)
    .filter((id) => id !== "");
  const invalid = ids.find((id) => !OPTION_ID.test(id));
  if (invalid !== undefined) {
    throw new BadRequestError(`Invalid ${option} id`);
  }
  return [...new Set(ids.map(Number))];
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
