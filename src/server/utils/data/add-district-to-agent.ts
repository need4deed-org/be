import { DataSource, EntityManager } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Postcode from "../../../data/entity/location/postcode.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import { getDistrictFromPostcode } from "../../../data/utils/get-district";
import { Voidable } from "../types";

export async function syncAgentDistrictFromPostcode(
  agent: Agent,
  postcode?: Voidable<Postcode | number>,
  manager: DataSource | EntityManager = dataSource,
): Promise<Agent> {
  const district = await getDistrictFromPostcode(
    postcode ?? agent.address?.postcode,
    manager,
  );
  agent.district = district;
  agent.districtId = district?.id ?? null;
  return agent;
}
