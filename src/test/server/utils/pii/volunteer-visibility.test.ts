import type { FastifyRequest } from "fastify";
import { UserRole } from "need4deed-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type User from "../../../../data/entity/user.entity";
import { getNeed4deedAgentId } from "../../../../server/utils/data/need4deed-agent";
import {
  isHiddenFromStaff,
  resolveStaffVolunteerScope,
} from "../../../../server/utils/pii/volunteer-visibility";

vi.mock("../../../../server/utils/data/need4deed-agent", () => ({
  getNeed4deedAgentId: vi.fn(),
}));

const mockNeed4deedAgentId = vi.mocked(getNeed4deedAgentId);

const requestAs = (role?: UserRole) =>
  ({
    authUser: role ? ({ id: 1, role } as unknown as User) : undefined,
  }) as unknown as FastifyRequest;

beforeEach(() => {
  vi.resetAllMocks();
  mockNeed4deedAgentId.mockResolvedValue(106);
});

describe("resolveStaffVolunteerScope", () => {
  it.each([UserRole.COORDINATOR, UserRole.ADMIN])(
    "gives %s the need4deed agent id",
    async (role) => {
      expect(await resolveStaffVolunteerScope(requestAs(role))).toEqual({
        need4deedAgentId: 106,
      });
    },
  );

  it.each([UserRole.AGENT, UserRole.VOLUNTEER, UserRole.USER, undefined])(
    "is null for %s without looking the agent up",
    async (role) => {
      expect(await resolveStaffVolunteerScope(requestAs(role))).toBeNull();
      expect(mockNeed4deedAgentId).not.toHaveBeenCalled();
    },
  );
});

describe("isHiddenFromStaff", () => {
  const scope = { need4deedAgentId: 106 };

  it("shows volunteers without an owner NGO", () => {
    expect(isHiddenFromStaff({ ownerAgentId: null }, scope)).toBe(false);
  });

  it("shows volunteers owned by need4deed's own NGO", () => {
    expect(isHiddenFromStaff({ ownerAgentId: 106 }, scope)).toBe(false);
  });

  it("hides volunteers owned by another NGO", () => {
    expect(isHiddenFromStaff({ ownerAgentId: 42 }, scope)).toBe(true);
  });

  it("hides every owned volunteer when need4deed's NGO is not found", () => {
    const unresolved = { need4deedAgentId: null };
    expect(isHiddenFromStaff({ ownerAgentId: 106 }, unresolved)).toBe(true);
    expect(isHiddenFromStaff({ ownerAgentId: null }, unresolved)).toBe(false);
  });
});
