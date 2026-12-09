import type { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type User from "../../../../data/entity/user.entity";
import { getActiveAgentMemberships } from "../../../../server/utils/data/get-agent-memberships";
import { getCallerOrganizationScope } from "../../../../server/utils/data/get-caller-organization-scope";
import { getSharingPeerAgentIds } from "../../../../server/utils/data/live-sharing-agents";
import { resolveOwnedVolunteerScope } from "../../../../server/utils/data/owned-volunteer-scope";
import {
  resolveCallerVisibility,
  VISIBLE_MATCH_STATUSES,
} from "../../../../server/utils/pii/visible-persons";

vi.mock("../../../../server/utils/data/get-agent-memberships", () => ({
  getActiveAgentMemberships: vi.fn(),
}));

vi.mock("../../../../server/utils/data/get-caller-organization-scope", () => ({
  getCallerOrganizationScope: vi.fn(),
}));

const NEED4DEED_AGENT_ID = 106;

vi.mock("../../../../server/utils/data/need4deed-agent", () => ({
  getNeed4deedAgentId: async () => 106,
}));

vi.mock("../../../../server/utils/data/live-sharing-agents", () => ({
  getSharingPeerAgentIds: vi.fn(),
}));

vi.mock("../../../../server/utils/data/owned-volunteer-scope", () => ({
  resolveOwnedVolunteerScope: vi.fn(),
}));

const mockMemberships = vi.mocked(getActiveAgentMemberships);
const mockOrgScope = vi.mocked(getCallerOrganizationScope);
const mockSharingPeers = vi.mocked(getSharingPeerAgentIds);
const mockOwnedScope = vi.mocked(resolveOwnedVolunteerScope);

const find = vi.fn();
const query = vi.fn();

const request = {
  server: { db: { agentPersonRepository: { find, manager: { query } } } },
} as unknown as FastifyRequest;

const makeUser = (
  role: UserRole,
  personId: number | null = 1,
  id = 100,
): User => ({ id, role, personId }) as unknown as User;

beforeEach(() => {
  vi.resetAllMocks();
  request.callerAgentIds = undefined;
  request.callerOrganizationScope = undefined;
  request.groupCoordinatorScope = undefined;
  mockOrgScope.mockResolvedValue({ organizationIds: [], agentIds: [] });
  mockSharingPeers.mockResolvedValue([]);
});

const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);

describe("resolveCallerVisibility", () => {
  it("returns empty sets (just the caller userId) for USER, no DB calls", async () => {
    const v = await resolveCallerVisibility(request, makeUser(UserRole.USER));
    expect(v.userId).toBe(100);
    expect([...v.personIds]).toEqual([]);
    expect([...v.opportunityIds]).toEqual([]);
    expect([...v.agentIds]).toEqual([]);
    expect(find).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("returns empty when the caller has no personId", async () => {
    const v = await resolveCallerVisibility(
      request,
      makeUser(UserRole.VOLUNTEER, null),
    );
    expect([...v.personIds]).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  describe("VOLUNTEER", () => {
    it("sees own person, the opportunities they're matched to, and those opportunities' agents", async () => {
      query.mockResolvedValueOnce([
        { opportunity_id: 11, agent_id: 42 },
        { opportunity_id: 12, agent_id: 42 },
        { opportunity_id: 13, agent_id: null },
      ]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.VOLUNTEER, 7),
      );

      expect(v.role).toBe(UserRole.VOLUNTEER);
      expect([...v.personIds]).toEqual([7]);
      expect(sorted(v.opportunityIds)).toEqual([11, 12, 13]);
      expect([...v.matchedAgentIds]).toEqual([42]);
      // Matched agents unlock title/address only, not the agents' comments.
      expect([...v.agentIds]).toEqual([]);
      // Matched by own person id, counting only MATCHED/ACTIVE links (be#1039).
      expect(query.mock.calls[0][1]).toEqual([
        7,
        [
          OpportunityVolunteerStatusType.MATCHED,
          OpportunityVolunteerStatusType.ACTIVE,
        ],
      ]);
      expect(find).not.toHaveBeenCalled();
    });

    it("sees the owning NGO like a matched agent", async () => {
      query.mockResolvedValueOnce([{ opportunity_id: 11, agent_id: 42 }]);
      mockOwnedScope.mockResolvedValueOnce({
        volunteerId: 3,
        ownerAgentId: 77,
      });

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.VOLUNTEER, 7),
      );

      expect(sorted(v.matchedAgentIds)).toEqual([42, 77]);
      expect([...v.agentIds]).toEqual([]);
      expect(sorted(v.opportunityIds)).toEqual([11]);
    });

    it("adds no owning NGO for a platform volunteer", async () => {
      query.mockResolvedValueOnce([{ opportunity_id: 11, agent_id: 42 }]);
      mockOwnedScope.mockResolvedValueOnce(null);
      const user = makeUser(UserRole.VOLUNTEER, 7);

      const v = await resolveCallerVisibility(request, user);

      expect([...v.matchedAgentIds]).toEqual([42]);
      expect(mockOwnedScope).toHaveBeenCalledWith(request, user);
    });
  });

  describe("AGENT", () => {
    it("sees own ∪ members ∪ matched volunteers' persons, plus their agents + opportunities", async () => {
      mockMemberships.mockResolvedValueOnce([
        { agentId: 42 },
        { agentId: 43 },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      find.mockResolvedValueOnce([{ personId: 1 }, { personId: 2 }]); // members
      query.mockResolvedValueOnce([
        { id: 100, person_id: 8 },
        { id: 100, person_id: null }, // opportunity with no matched volunteer
        { id: 101, person_id: 9 },
      ]);
      query.mockResolvedValueOnce([{ person_id: 11 }]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(sorted(v.agentIds)).toEqual([42, 43]);
      expect(sorted(v.personIds)).toEqual([1, 2, 8, 9, 11]);
      expect(sorted(v.ownerAgentIds)).toEqual([42, 43]);
      expect(sorted(v.opportunityIds)).toEqual([100, 101]);
      // member lookup scoped to the caller's ACTIVE agent memberships only;
      // a PENDING co-applicant must not get their PII unmasked
      expect(find).toHaveBeenNthCalledWith(1, {
        where: {
          agentId: expect.anything(),
          status: AgentMembershipStatus.ACTIVE,
        },
      });

      expect(query.mock.calls[0][1]).toEqual([
        [42, 43],
        VISIBLE_MATCH_STATUSES,
        [42, 43],
      ]);
    });

    it("gives a member of the need4deed agent no owner rights over the pool (be#1468)", async () => {
      mockMemberships.mockResolvedValueOnce([
        { agentId: 42 },
        { agentId: NEED4DEED_AGENT_ID },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      find.mockResolvedValueOnce([]);
      query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(sorted(v.agentIds)).toEqual(
        [42, NEED4DEED_AGENT_ID].sort((a, b) => a - b),
      );
      expect(sorted(v.ownerAgentIds)).toEqual([42]);
      expect(query.mock.calls[0][1][2]).toEqual([42]);
      expect(query.mock.calls[1][1]).toEqual([
        expect.arrayContaining([42, NEED4DEED_AGENT_ID]),
        [42],
      ]);
    });

    it("counts only the caller's own agents as visible owners", async () => {
      mockMemberships.mockResolvedValueOnce([
        { agentId: 42 },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      find.mockResolvedValueOnce([]);
      query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(sorted(v.ownerAgentIds)).toEqual([42]);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it("stops at own person when the AGENT has no memberships", async () => {
      mockMemberships.mockResolvedValueOnce([]); // no memberships

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 5),
      );

      expect([...v.personIds]).toEqual([5]);
      expect([...v.agentIds]).toEqual([]);
      expect([...v.opportunityIds]).toEqual([]);
      expect(v.need4deedAgentId).toBe(NEED4DEED_AGENT_ID);
      expect(v.excludePlatformPool).toBeUndefined();
      expect(find).not.toHaveBeenCalled(); // no member lookup
      expect(query).not.toHaveBeenCalled(); // no opportunity query
    });

    it("scopes a pure Träger user to their Träger's NGOs without platform pool or PII access", async () => {
      mockMemberships.mockResolvedValueOnce([]);
      mockOrgScope.mockResolvedValueOnce({
        organizationIds: [10],
        agentIds: [42, 43, NEED4DEED_AGENT_ID],
      });

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 5),
      );

      expect(v.excludePlatformPool).toBe(true);
      expect(sorted(v.ownerAgentIds)).toEqual([42, 43]);
      expect(sorted(v.orgScopeAgentIds!)).toEqual([42, 43]);
      expect([...v.agentIds]).toEqual([]);
      expect([...v.opportunityIds]).toEqual([]);
      expect([...v.personIds]).toEqual([5]);
      expect(find).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it("still excludes the platform pool when a Träger has no linked NGOs", async () => {
      mockMemberships.mockResolvedValueOnce([]);
      mockOrgScope.mockResolvedValueOnce({
        organizationIds: [10],
        agentIds: [],
      });

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 5),
      );

      expect(v.excludePlatformPool).toBe(true);
      expect([...v.ownerAgentIds]).toEqual([]);
    });

    it("keeps platform pool access for a mixed NGO + Träger member while adding Träger NGOs to ownerAgentIds", async () => {
      mockMemberships.mockResolvedValueOnce([
        { agentId: 42 },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      mockOrgScope.mockResolvedValueOnce({
        organizationIds: [10],
        agentIds: [42, 43, NEED4DEED_AGENT_ID],
      });
      find.mockResolvedValueOnce([{ personId: 1 }, { personId: 2 }]);
      query.mockResolvedValueOnce([{ id: 100, person_id: 8 }]);
      query.mockResolvedValueOnce([{ person_id: 11 }]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(v.excludePlatformPool).toBeUndefined();
      expect(sorted(v.agentIds)).toEqual([42]);
      expect(sorted(v.ownerAgentIds)).toEqual([42, 43]);
      expect(sorted(v.orgScopeAgentIds!)).toEqual([43]);
      expect(sorted(v.opportunityIds)).toEqual([100]);
      expect(sorted(v.personIds)).toEqual([1, 2, 8, 11]);
    });

    it("excludes the platform pool for a Träger member whose only direct NGO membership is inactive", async () => {
      mockMemberships.mockResolvedValueOnce([
        {
          agentId: 42,
          agent: { engagementStatus: AgentEngagementStatusType.INACTIVE },
        },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      mockOrgScope.mockResolvedValueOnce({
        organizationIds: [10],
        agentIds: [43],
      });
      find.mockResolvedValueOnce([]);
      query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(v.excludePlatformPool).toBe(true);
      expect(sorted(v.ownerAgentIds)).toEqual([42, 43]);
      expect(sorted(v.orgScopeAgentIds!)).toEqual([43]);
    });

    it("excludes live-sharing peers from orgScopeAgentIds directly in resolveCallerVisibility", async () => {
      mockMemberships.mockResolvedValueOnce([
        { agentId: 42 },
      ] as unknown as Awaited<ReturnType<typeof getActiveAgentMemberships>>);
      mockOrgScope.mockResolvedValueOnce({
        organizationIds: [10],
        agentIds: [42, 43, 44],
      });
      mockSharingPeers.mockResolvedValueOnce([42, 43]);
      find.mockResolvedValueOnce([{ personId: 1 }]);
      query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const v = await resolveCallerVisibility(
        request,
        makeUser(UserRole.AGENT, 1),
      );

      expect(mockSharingPeers).toHaveBeenCalledWith(request, [42]);
      expect(sorted(v.ownerAgentIds)).toEqual([42, 43, 44]);
      expect(sorted(v.orgScopeAgentIds!)).toEqual([44]);
    });
  });
});
