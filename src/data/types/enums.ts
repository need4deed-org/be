import { Lang } from "need4deed-sdk";

export enum Role {
  USER = "user",
  COORDINATOR = "coordinator",
  AGENT = "agent",
  VOLUNTEER = "volunteer",
  ADMIN = "admin",
}

export { Lang as Country };

export enum GermanCity {
  BERLIN = "Berlin",
  POTSDAM = "Potsdam",
}

export enum AgentPersonSource {
  PUBLIC_FORM = "public-form",
}

export enum DealType {
  VOLUNTEER = "volunteer",
  OPPORTUNITY = "opportunity",
}

export enum ConfigType {
  SCHEMA = "schema",
  REFERENCE_DATA = "reference_data",
  MASTER_DATA = "master_data",
  TRUNCATE_ALL = "truncate-all",
}
