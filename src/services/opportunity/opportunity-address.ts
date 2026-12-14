import { OpportunityType } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { BadRequestError } from "../../config";
import Address from "../../data/entity/location/address.entity";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { getDistrictFromPostcode } from "../../data/utils/get-district";
import {
  createAddress,
  deleteAddressIfUnshared,
  patchOrReplaceAddress,
} from "../../server/utils/data/address";

export async function clearStaleAccompanying(
  manager: EntityManager,
  opportunity: Opportunity,
  {
    alsoClearOnetimer,
    keepDistrict = false,
  }: { alsoClearOnetimer: boolean; keepDistrict?: boolean },
): Promise<void> {
  await manager.update(Opportunity, opportunity.id, {
    accompanyingId: null,
    ...(alsoClearOnetimer ? { onetimerId: null } : {}),
    ...(opportunity.type === OpportunityType.ACCOMPANYING && !keepDistrict
      ? { districtId: null }
      : {}),
  });
  if (opportunity.accompanyingId) {
    await manager.delete(Accompanying, opportunity.accompanyingId);
  }
  if (alsoClearOnetimer && opportunity.onetimerId) {
    await manager.delete(Onetimer, opportunity.onetimerId);
  }
}

export async function lockedAddressId(
  manager: EntityManager,
  opportunityId: number,
): Promise<number | null> {
  const locked = await manager.findOne(Opportunity, {
    select: { id: true, addressId: true },
    where: { id: opportunityId },
    lock: { mode: "pessimistic_write" },
  });
  return locked?.addressId ?? null;
}

export async function upsertOwnAddress(
  manager: EntityManager,
  opportunity: Opportunity,
  address: Pick<Address, "street" | "city" | "postcodeId">,
): Promise<void> {
  const { postcodeId, ...fields } = address;
  const currentAddressId = await lockedAddressId(manager, opportunity.id);
  const addressId = currentAddressId
    ? await patchOrReplaceAddress(
        { entity: Opportunity, id: opportunity.id },
        { id: currentAddressId, ...fields },
        { id: postcodeId },
        manager,
      )
    : (await createAddress(fields, { id: postcodeId }, manager))?.id;
  if (!addressId) {
    throw new BadRequestError("Opportunity address not saved.");
  }
  await storeDistrictOfPostcode(manager, opportunity.id, postcodeId, {
    addressId,
  });
}

async function storeDistrictOfPostcode(
  manager: EntityManager,
  opportunityId: number,
  postcodeId: number,
  alongside: Partial<Opportunity> = {},
): Promise<void> {
  const district = await getDistrictFromPostcode(postcodeId, manager);
  await manager.update(Opportunity, opportunityId, {
    ...alongside,
    districtId: district?.id ?? null,
  });
}

export async function removeOwnAddress(
  manager: EntityManager,
  opportunity: Opportunity,
): Promise<void> {
  const addressId = await lockedAddressId(manager, opportunity.id);
  if (!addressId) {
    return;
  }
  await manager.update(Opportunity, opportunity.id, {
    addressId: null,
    districtId: null,
  });
  await deleteAddressIfUnshared(addressId, manager);
}

// A postcode without a district link leaves the district to the backfill.
export async function syncAppointmentDistrict(
  manager: EntityManager,
  opportunityId: number,
): Promise<void> {
  const opportunity = await manager.findOne(Opportunity, {
    where: { id: opportunityId },
    relations: ["accompanying"],
  });
  const postcodeId = opportunity?.accompanying?.postcodeId;
  if (postcodeId) {
    await storeDistrictOfPostcode(manager, opportunityId, postcodeId);
  }
}
