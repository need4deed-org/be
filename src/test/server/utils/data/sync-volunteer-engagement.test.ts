import {
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OpportunityVolunteer from "../../../../data/entity/m2m/opportunity-volunteer";
import VolunteerAuditLog from "../../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../../data/entity/volunteer/volunteer.entity";
import { isVolunteerDeactivated } from "../../../../server/utils/data/is-volunteer-deactivated";
import { hasRecentOnetimerMatch } from "../../../../server/utils/data/onetimer-active-period";
import {
  syncEngagementForMatchChange,
  syncVolunteerEngagement,
} from "../../../../server/utils/data/sync-volunteer-engagement";

vi.mock("../../../../server/utils/data/onetimer-active-period", () => ({
  hasRecentOnetimerMatch: vi.fn(),
}));
vi.mock("../../../../server/utils/data/is-volunteer-deactivated", () => ({
  isVolunteerDeactivated: vi.fn().mockResolvedValue(false),
}));

const exists = vi.fn();
const update = vi.fn();
const findOne = vi.fn();
const insertRow = vi.fn();
const into = vi.fn();
const createQueryBuilder = () => ({
  insert: () => ({
    into: (target: unknown, columns: string[]) => {
      into(target, columns);
      return {
        values: (values: object) => ({
          execute: () => insertRow(target, values),
        }),
      };
    },
  }),
});
const manager = {
  exists,
  update,
  findOne,
  createQueryBuilder,
} as unknown as EntityManager;

beforeEach(() => {
  vi.clearAllMocks();
  update.mockResolvedValue({ affected: 1 });
  findOne.mockResolvedValue({
    id: 7,
    statusEngagement: VolunteerStateEngagementType.UNRESPONSIVE,
  });
});

describe("syncVolunteerEngagement", () => {
  it("release mode leaves everything alone while another match is active", async () => {
    exists.mockResolvedValue(true);

    await syncVolunteerEngagement(manager, 7, "release");

    expect(update).not.toHaveBeenCalled();
    expect(insertRow).not.toHaveBeenCalled();
  });

  it("release mode takes back Active once no match is active", async () => {
    exists.mockResolvedValue(false);

    await syncVolunteerEngagement(manager, 7, "release");

    expect(update).toHaveBeenCalledWith(
      Volunteer,
      { id: 7, statusEngagement: VolunteerStateEngagementType.ACTIVE },
      { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
    );
  });

  it("doesn't promote a deactivated volunteer with an active match", async () => {
    exists.mockResolvedValue(true);
    vi.mocked(isVolunteerDeactivated).mockResolvedValueOnce(true);

    await syncVolunteerEngagement(manager, 7);

    expect(update).not.toHaveBeenCalled();
    expect(insertRow).not.toHaveBeenCalled();
  });

  it("sets Active (and clears the return date) when the volunteer has an active match", async () => {
    exists.mockResolvedValue(true);

    await syncVolunteerEngagement(manager, 7);

    expect(exists).toHaveBeenCalledWith(OpportunityVolunteer, {
      where: { volunteerId: 7, status: OpportunityVolunteerStatusType.ACTIVE },
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      Volunteer,
      { id: 7 },
      {
        statusEngagement: VolunteerStateEngagementType.ACTIVE,
        dateReturn: null,
      },
    );
    expect(insertRow).toHaveBeenCalledTimes(1);
    expect(into).toHaveBeenCalledWith(VolunteerAuditLog, [
      "volunteerId",
      "type",
      "detail",
      "occurredAt",
      "actorUserId",
    ]);
    expect(insertRow).toHaveBeenCalledWith(
      VolunteerAuditLog,
      expect.objectContaining({
        volunteerId: 7,
        type: "availability_changed",
        detail: `Status changed from ${VolunteerStateEngagementType.UNRESPONSIVE} to ${VolunteerStateEngagementType.ACTIVE}.`,
        actorUserId: undefined,
      }),
    );
  });

  it("writes no audit row when the volunteer was already Active", async () => {
    exists.mockResolvedValue(true);
    findOne.mockResolvedValue({
      id: 7,
      statusEngagement: VolunteerStateEngagementType.ACTIVE,
    });

    await syncVolunteerEngagement(manager, 7);

    expect(update).toHaveBeenCalledTimes(1);
    expect(insertRow).not.toHaveBeenCalled();
  });

  it("moves Active to Available when no match is active, without touching other statuses", async () => {
    exists.mockResolvedValue(false);

    await syncVolunteerEngagement(manager, 7);

    expect(update).toHaveBeenCalledTimes(1);
    // The where clause only matches a volunteer whose stored status is Active,
    // so a status a coordinator set by hand (e.g. Unresponsive) stays as it is.
    expect(update).toHaveBeenCalledWith(
      Volunteer,
      { id: 7, statusEngagement: VolunteerStateEngagementType.ACTIVE },
      { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
    );
    expect(insertRow).toHaveBeenCalledWith(
      VolunteerAuditLog,
      expect.objectContaining({
        volunteerId: 7,
        type: "availability_changed",
        detail: `Status changed from ${VolunteerStateEngagementType.ACTIVE} to ${VolunteerStateEngagementType.AVAILABLE}.`,
      }),
    );
  });

  it.each(["follow", "release"] as const)(
    "%s mode keeps Active while a recent accompanying or event holds it",
    async (mode) => {
      exists.mockResolvedValue(false);
      vi.mocked(hasRecentOnetimerMatch).mockResolvedValueOnce(true);

      await syncVolunteerEngagement(manager, 7, mode);

      expect(hasRecentOnetimerMatch).toHaveBeenCalledWith(manager, 7);
      expect(update).not.toHaveBeenCalled();
      expect(insertRow).not.toHaveBeenCalled();
    },
  );

  it("writes no audit row when the volunteer wasn't Active", async () => {
    exists.mockResolvedValue(false);
    update.mockResolvedValue({ affected: 0 });

    await syncVolunteerEngagement(manager, 7);

    expect(insertRow).not.toHaveBeenCalled();
  });
});

describe("syncEngagementForMatchChange", () => {
  const { ACTIVE, MATCHED, PAST, PENDING } = OpportunityVolunteerStatusType;

  it("sets Active when a match becomes Active", async () => {
    exists.mockResolvedValue(true);
    await syncEngagementForMatchChange(manager, 7, MATCHED, ACTIVE);
    expect(update).toHaveBeenCalledWith(
      Volunteer,
      { id: 7 },
      expect.objectContaining({
        statusEngagement: VolunteerStateEngagementType.ACTIVE,
      }),
    );
  });

  it("takes Active back when an Active match leaves Active (also not via Past)", async () => {
    exists.mockResolvedValue(false);
    await syncEngagementForMatchChange(manager, 7, ACTIVE, MATCHED);
    expect(update).toHaveBeenCalledWith(
      Volunteer,
      { id: 7, statusEngagement: VolunteerStateEngagementType.ACTIVE },
      { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
    );
  });

  it("leaves engagement alone for transitions that don't touch Active", async () => {
    await syncEngagementForMatchChange(manager, 7, MATCHED, PAST);
    await syncEngagementForMatchChange(manager, 7, PENDING, undefined);
    await syncEngagementForMatchChange(manager, 7, PAST, undefined);
    expect(exists).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
