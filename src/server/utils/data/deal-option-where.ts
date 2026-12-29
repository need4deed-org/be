import { FindOperator, Raw } from "typeorm";

export type DealOption = "language" | "activity" | "skill" | "district";

export function dealOptionIds(value: string | string[] | undefined): string[] {
  return [value ?? []].flat().filter(Boolean);
}

export function dealHasAnyOption(
  option: DealOption,
  ids: string[],
): FindOperator<unknown> {
  const param = `deal${option[0].toUpperCase()}${option.slice(1)}Ids`;
  return Raw(
    (column) =>
      `EXISTS (SELECT 1 FROM deal_${option} j WHERE j.deal_id = ${column} AND j.${option}_id = ANY(:${param}))`,
    { [param]: ids },
  );
}
