import { SortOrder } from "need4deed-sdk";
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  QueryFailedError,
} from "typeorm";
import { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity";
import { BadRequestError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import { getRepository } from "../../../data/utils";
import logger from "../../../logger";

export async function patchEntity<E extends { id: number }>(
  entity: new () => E,
  data: Partial<E>,
  entityId?: number,
  manager: DataSource | EntityManager = dataSource,
): Promise<boolean | void> {
  const repository = getRepository(manager, entity);

  const id = entityId || data?.id;
  if (!id) {
    throw new BadRequestError("Missing id for object update.");
  }

  return await repository
    .update({ id } as FindOptionsWhere<E>, data as QueryDeepPartialEntity<E>)
    .then((response) => response.affected === 1)
    .catch((error) => {
      if (error instanceof QueryFailedError) {
        throw new BadRequestError(
          `Invalid data for patching:${entity.name} object id:${id}`,
        );
      }
    });
}

export function getOrderDirection(orderDirection: SortOrder): "ASC" | "DESC" {
  if (orderDirection === SortOrder.NewToOld) {
    return "DESC";
  }
  if (orderDirection === SortOrder.OldToNew) {
    return "ASC";
  }

  logger.warn(`Unknown sort order: ${orderDirection}, defaulting to DESC`);
  return "DESC";
}

export function normalizeStringArrayInput(input: string | string[]) {
  return Array.isArray(input) ? In(input) : input;
}
