import { BaseError } from "./base";

export class DatabaseError extends BaseError {
  public readonly detail?: string;
  public readonly code?: string;

  constructor(
    message: string,
    statusCode = 500,
    detail?: string,
    code?: string,
  ) {
    super(message, statusCode);
    this.detail = detail;
    this.code = code;
  }
}

export class EntityNotFoundError extends DatabaseError {
  constructor(entityName: string, criteria: unknown) {
    super(
      `${entityName} with criteria ${JSON.stringify(criteria)} was not found`,
      404,
    );
  }
}

export class ConflictError extends DatabaseError {
  constructor(detail: string, message = "Conflict: Resource already exists") {
    super(message, 409, detail);
  }
}
