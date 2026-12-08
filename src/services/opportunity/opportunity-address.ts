import { OpportunityType } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import Address from "../../data/entity/location/address.entity";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { getDistrictFromPostcode } from "../../data/utils/get-district";
import { createAddress, patchAddress } from "../../server/utils/data/address";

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

export async function upsertOwnAddress(
  manager: EntityManager,
  opportunity: Opportunity,
  address: Pick<Address, "street" | "city" | "postcodeId">,
): Promise<void> {
  const { postcodeId, ...fields } = address;
  let addressId = opportunity.addressId;
  if (addressId) {
    await patchAddress(
      { id: addressId, ...fields },
      { id: postcodeId },
      manager,
    );
  } else {
    addressId = (await createAddress(fields, { id: postcodeId }, manager))?.id;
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
  if (!opportunity.addressId) {
    return;
  }
  await manager.update(Opportunity, opportunity.id, {
    addressId: null,
    districtId: null,
  });
  await manager.delete(Address, opportunity.addressId);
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
