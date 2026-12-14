import { DataSource, EntityManager } from "typeorm";
import { BadRequestError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import { getPostcode, getRepository } from "../../../data/utils";
import { patchEntity } from "./common";

export { getPostcode } from "../../../data/utils";

export async function patchAddress(
  addressData: Partial<Address>,
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<boolean> {
  const address = { ...addressData } as Address;

  if (postcodeData?.id || postcodeData?.value) {
    const postcodeId = await resolvePostcodeId(postcodeData, manager);
    if (!postcodeId) {
      return false;
    }
    address.postcodeId = postcodeId;
  }

  return Boolean(await patchEntity(Address, address, undefined, manager));
}

export async function resolvePostcodeId(
  postcodeData: Partial<Postcode> | undefined,
  manager: DataSource | EntityManager = dataSource,
): Promise<number | undefined> {
  if (postcodeData?.id) {
    return postcodeData.id;
  }
  if (!postcodeData?.value) {
    return undefined;
  }
  const postcode = await getPostcode(postcodeData.value, {
    createOnlyGerman: true,
    manager,
  });
  return postcode?.id;
}

export async function resolveAddressPostcode(
  value: string | undefined,
  manager: DataSource | EntityManager = dataSource,
): Promise<Partial<Postcode>> {
  if (!value) {
    return {};
  }
  const id = await resolvePostcodeId({ value }, manager);
  if (!id) {
    throw new BadRequestError("Address not saved: invalid postcode.");
  }
  return { id };
}

export async function createAddress(
  addressData: Partial<Address>,
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<Address | null> {
  const addressRepository = getRepository(manager, Address);

  const postcodeId = await resolvePostcodeId(postcodeData, manager);
  if (!postcodeId) {
    return null;
  }

  const address = addressRepository.create({ ...addressData, postcodeId });
  return await addressRepository.save(address);
}

type AddressOwnerEntity =
  | typeof Agent
  | typeof Opportunity
  | typeof Organization
  | typeof Person;

export type AddressOwner = { entity: AddressOwnerEntity; id: number };

const OWNER_TABLES = new Map<AddressOwnerEntity, string>([
  [Agent, "agent"],
  [Opportunity, "opportunity"],
  [Organization, "organization"],
  [Person, "person"],
]);

function ownerTable(entity: AddressOwnerEntity): string {
  const table = OWNER_TABLES.get(entity);
  if (!table) {
    throw new Error(`No address owner table for ${entity.name}.`);
  }
  return table;
}

export async function isAddressShared(
  addressId: number,
  manager: DataSource | EntityManager = dataSource,
  except?: AddressOwner,
): Promise<boolean> {
  const [{ shared }]: { shared: boolean }[] = await manager.query(
    `SELECT EXISTS (SELECT 1 FROM "agent" WHERE "address_id" = $1 AND ($2 <> 'agent' OR "id" <> $3))
         OR EXISTS (SELECT 1 FROM "person" WHERE "address_id" = $1 AND ($2 <> 'person' OR "id" <> $3))
         OR EXISTS (SELECT 1 FROM "opportunity" WHERE "address_id" = $1 AND ($2 <> 'opportunity' OR "id" <> $3))
         OR EXISTS (SELECT 1 FROM "organization" WHERE "address_id" = $1 AND ($2 <> 'organization' OR "id" <> $3))
       AS "shared"`,
    [addressId, except ? ownerTable(except.entity) : "", except?.id ?? 0],
  );
  return shared;
}

export async function deleteAddressIfUnshared(
  addressId: number,
  manager: EntityManager,
): Promise<void> {
  const repository = getRepository(manager, Address);
  const address = await repository.findOne({
    where: { id: addressId },
    lock: { mode: "pessimistic_write" },
  });
  if (address && !(await isAddressShared(addressId, manager))) {
    await repository.delete({ id: addressId });
  }
}

export async function lockOwnerAddressId(
  owner: AddressOwner,
  manager: EntityManager,
): Promise<number | null> {
  const locked = await manager.getRepository(owner.entity).findOne({
    select: { id: true, addressId: true },
    where: { id: owner.id },
    lock: { mode: "pessimistic_write" },
  });
  return locked?.addressId ?? null;
}

export async function patchOrReplaceAddress(
  owner: AddressOwner,
  addressData: Partial<Address> & { id: number },
  postcodeData: Partial<Postcode>,
  manager: DataSource | EntityManager = dataSource,
): Promise<number | false> {
  let addressId = addressData.id;
  if (
    manager instanceof EntityManager &&
    manager.queryRunner?.isTransactionActive
  ) {
    const lockedId = await lockOwnerAddressId(owner, manager);
    if (!lockedId) {
      return false;
    }
    addressId = lockedId;
    await manager.getRepository(Address).findOne({
      where: { id: addressId },
      lock: { mode: "pessimistic_write" },
    });
  }

  const shared = await isAddressShared(addressId, manager, owner);
  if (!shared) {
    return (await patchAddress(
      { ...addressData, id: addressId },
      postcodeData,
      manager,
    ))
      ? addressId
      : false;
  }

  const current = await getRepository(manager, Address).findOneBy({
    id: addressId,
  });
  if (!current) {
    return false;
  }

  const { id: _addressId, ...patchFields } = addressData;
  const created = await createAddress(
    {
      street: current.street,
      city: current.city,
      ...patchFields,
    },
    postcodeData?.id || postcodeData?.value
      ? postcodeData
      : { id: current.postcodeId },
    manager,
  );
  if (!created) {
    return false;
  }

  const entityManager =
    manager instanceof DataSource ? manager.manager : manager;
  await entityManager.update(owner.entity, owner.id, {
    addressId: created.id,
  });
  return created.id;
}
