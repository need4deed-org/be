import { FindOperator } from "typeorm";

export function rawConditions(operator: unknown): FindOperator<unknown>[] {
  if (!(operator instanceof FindOperator)) {
    return [];
  }
  if (operator.type === "and") {
    return (operator.value as unknown[]).flatMap(rawConditions);
  }
  return operator.type === "raw" ? [operator] : [];
}

export function rawParameters(operator: unknown): Record<string, unknown> {
  return Object.assign(
    {},
    ...rawConditions(operator).map((raw) => raw.objectLiteralParameters),
  );
}

export function rawSql(operator: unknown, alias: string): string[] {
  return rawConditions(operator).map((raw) => raw.getSql!(alias));
}
