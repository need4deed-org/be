import { beforeEach, describe, expect, it, vi } from "vitest";
import type Agent from "../../../../data/entity/opportunity/agent.entity";
import { getDistrictFromPostcode } from "../../../../data/utils/get-district";
import { syncAgentDistrictFromPostcode } from "../../../../server/utils";

vi.mock("../../../../data/utils/get-district", () => ({
  getDistrictFromPostcode: vi.fn(),
}));

const mockedGetDistrictFromPostcode = vi.mocked(getDistrictFromPostcode);

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 1,
    districtId: undefined,
    district: undefined,
    address: undefined,
    ...overrides,
  } as Agent;
}

function makeDistrict(overrides: Record<string, unknown> = {}) {
  return { id: 1, title: "Test District", ...overrides };
}

describe("syncAgentDistrictFromPostcode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sets district and districtId from the given postcode", async () => {
    const district = makeDistrict({ id: 7 });
    const postcode = { id: 3, value: "12627" } as any;
    mockedGetDistrictFromPostcode.mockResolvedValue(district as any);

    const agent = makeAgent();
    const result = await syncAgentDistrictFromPostcode(agent, postcode);

    expect(mockedGetDistrictFromPostcode).toHaveBeenCalledWith(
      postcode,
      expect.anything(),
    );
    expect(result.district).toBe(district);
    expect(result.districtId).toBe(7);
  });

  it("overwrites an existing, already-set districtId", async () => {
    const district = makeDistrict({ id: 9 });
    mockedGetDistrictFromPostcode.mockResolvedValue(district as any);

    // Simulates the exact drift bug (be#827): agent already has a stale
    // districtId (e.g. previously client-supplied) that disagrees with what
    // its real postcode resolves to.
    const agent = makeAgent({ districtId: 1 });
    const result = await syncAgentDistrictFromPostcode(agent, {
      id: 5,
    } as any);

    expect(result.districtId).toBe(9);
  });

  it("accepts a bare postcode id (be#1059 create path)", async () => {
    const district = makeDistrict({ id: 8 });
    mockedGetDistrictFromPostcode.mockResolvedValue(district as any);

    const result = await syncAgentDistrictFromPostcode(makeAgent(), 3);

    expect(mockedGetDistrictFromPostcode).toHaveBeenCalledWith(
      3,
      expect.anything(),
    );
    expect(result.districtId).toBe(8);
  });

  it("falls back to agent.address?.postcode when no postcode argument is given", async () => {
    const district = makeDistrict({ id: 2 });
    const postcode = { id: 4 } as any;
    mockedGetDistrictFromPostcode.mockResolvedValue(district as any);

    const agent = makeAgent({ address: { postcode } as any });
    await syncAgentDistrictFromPostcode(agent);

    expect(mockedGetDistrictFromPostcode).toHaveBeenCalledWith(
      postcode,
      expect.anything(),
    );
  });

  it("clears district/districtId when no district resolves for the postcode", async () => {
    mockedGetDistrictFromPostcode.mockResolvedValue(null);

    const agent = makeAgent({ districtId: 1, district: makeDistrict() as any });
    const result = await syncAgentDistrictFromPostcode(agent, {
      id: 99,
    } as any);

    expect(result.districtId).toBeNull();
    expect(result.district).toBeNull();
  });
});
