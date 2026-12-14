import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../../data/data-source";
import Address from "../../../../data/entity/location/address.entity";
import Postcode from "../../../../data/entity/location/postcode.entity";
import Agent from "../../../../data/entity/opportunity/agent.entity";
import Person from "../../../../data/entity/person.entity";
import { getRepository } from "../../../../data/utils";
import { patchOrReplaceAddress } from "../../../../server/utils/data/address";
import { randomNumericSuffix } from "../../../random";
import { firstSeeded } from "../../../seeded";
import { captureSql } from "../../../sql-capture";

function lockOn(queries: string[], table: string): number {
  return queries.findIndex(
    (sql) =>
      new RegExp(`FROM (?:"[^"]+"\\.)?"${table}"`).test(sql) &&
      sql.includes("FOR UPDATE"),
  );
}

describe("patchOrReplaceAddress lock order", () => {
  const createdAddressIds: number[] = [];

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
  });

  afterAll(async () => {
    for (const id of createdAddressIds) {
      await getRepository(dataSource, Address).delete({ id });
    }
  });

  it("locks the Person row before the Address row inside a transaction", async () => {
    const postcode = await firstSeeded(getRepository(dataSource, Postcode));
    const address = await getRepository(dataSource, Address).save(
      new Address({ street: "Lock Order St", postcodeId: postcode.id }),
    );
    createdAddressIds.push(address.id);
    const person = await getRepository(dataSource, Person).save(
      new Person({
        firstName: "LockOrder",
        lastName: `Test-${randomNumericSuffix()}`,
        addressId: address.id,
      }),
    );

    const queries = await dataSource.transaction((manager) =>
      captureSql(() =>
        patchOrReplaceAddress(
          { entity: Person, id: person.id },
          { id: address.id },
          { id: postcode.id },
          manager,
        ),
      ),
    );

    expect(lockOn(queries, "person")).toBeGreaterThanOrEqual(0);
    expect(lockOn(queries, "address")).toBeGreaterThan(
      lockOn(queries, "person"),
    );
  });
  it("locks the Agent row before the Address row inside a transaction", async () => {
    const postcode = await firstSeeded(getRepository(dataSource, Postcode));
    const address = await getRepository(dataSource, Address).save(
      new Address({ street: "Agent Lock St", postcodeId: postcode.id }),
    );
    createdAddressIds.push(address.id);
    const agent = await getRepository(dataSource, Agent).save(
      new Agent({
        title: `Agent Lock Order ${randomNumericSuffix()}`,
        addressId: address.id,
      }),
    );

    try {
      const queries = await dataSource.transaction((manager) =>
        captureSql(() =>
          patchOrReplaceAddress(
            { entity: Agent, id: agent.id },
            { id: address.id },
            { id: postcode.id },
            manager,
          ),
        ),
      );

      expect(lockOn(queries, "agent")).toBeGreaterThanOrEqual(0);
      expect(lockOn(queries, "address")).toBeGreaterThan(
        lockOn(queries, "agent"),
      );
    } finally {
      await getRepository(dataSource, Agent).delete({ id: agent.id });
    }
  });
});
