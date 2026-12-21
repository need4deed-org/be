import { ApiVolunteerAuditLogMatch } from "need4deed-sdk";
import { QueryRunner } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { fillVolunteerAuditLogMatch } from "../../../data/utils/fill-volunteer-audit-log-match";
import { randomNumericSuffix } from "../../random";
import { createOpportunity, createVolunteer } from "../match-fixtures";

describe("fillVolunteerAuditLogMatch", () => {
  const suffix = randomNumericSuffix();
  let queryRunner: QueryRunner;
  let volunteer: Volunteer;
  let neighbour: Volunteer;
  let opportunity: Opportunity;
  let other: Opportunity;
  let hashTitled: Opportunity;
  let deletedId: number;
  let filled: number;
  const ids: Record<string, number> = {};
  let at = Date.UTC(2026, 9, 1);

  const insertEntry = async (
    key: string,
    detail: string,
    {
      pairedWith,
      owner = volunteer,
      match = null,
    }: {
      pairedWith?: Opportunity;
      owner?: Volunteer;
      match?: ApiVolunteerAuditLogMatch | null;
    } = {},
  ) => {
    const occurredAt = new Date((at += 1000));
    const [{ id }] = await queryRunner.query(
      `INSERT INTO volunteer_audit_log (volunteer_id, type, detail, match, occurred_at)
       VALUES ($1, 'opportunity_status_changed', $2, $3, $4) RETURNING id`,
      [owner.id, detail, match, occurredAt],
    );
    ids[key] = id;
    if (pairedWith) {
      await queryRunner.query(
        `INSERT INTO opportunity_audit_log (opportunity_id, type, detail, occurred_at)
         VALUES ($1, 'match-changed', $2, $3)`,
        [pairedWith.id, `Volunteer #${owner.id} linked.`, occurredAt],
      );
    }
    return occurredAt;
  };

  const matchOf = async (key: string) =>
    (
      await queryRunner.manager.findOneByOrFail(VolunteerAuditLog, {
        id: ids[key],
      })
    ).match;

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const manager = queryRunner.manager;

    volunteer = await createVolunteer(manager);
    neighbour = await createVolunteer(manager);
    opportunity = await createOpportunity(manager, `Fill match ${suffix}`);
    other = await createOpportunity(manager, `Fill match other ${suffix}`);
    hashTitled = await createOpportunity(manager, `#9${suffix}`);
    const deleted = await createOpportunity(manager, `Fill gone ${suffix}`);
    deletedId = deleted.id;
    await manager.delete(Opportunity, { id: deletedId });
    const title = opportunity.title;

    await insertEntry(
      "linkedPaired",
      `Linked to opportunity "${title}" as opp-matched.`,
      { pairedWith: opportunity },
    );
    const shared = await insertEntry(
      "neighbourSameMoment",
      `Linked to opportunity "${title}" as opp-pending.`,
      { owner: neighbour },
    );
    await queryRunner.query(
      `INSERT INTO opportunity_audit_log (opportunity_id, type, detail, occurred_at)
       VALUES ($1, 'match-changed', $2, $3)`,
      [other.id, `Volunteer #${volunteer.id} linked.`, shared],
    );
    await insertEntry(
      "linkedImported",
      `Linked to opportunity "${title}" (imported).`,
    );
    await insertEntry(
      "removed",
      `Removed from opportunity "${title}" (was opp-past).`,
    );
    await insertEntry(
      "changedFrom",
      `Opportunity "${other.title}" status changed from opp-pending to opp-active.`,
      { pairedWith: other },
    );
    await insertEntry(
      "changedTo",
      `Opportunity "${title}" status changed to opp-active.`,
    );
    await insertEntry(
      "untitled",
      `Removed from opportunity "#${deletedId}" (was opp-matched).`,
    );
    await insertEntry(
      "hashOfTitledOpportunity",
      `Removed from opportunity "#${other.id}" (was opp-matched).`,
    );
    await insertEntry(
      "hashTitle",
      `Linked to opportunity "${hashTitled.title}".`,
    );
    await insertEntry("hashTooLong", `Linked to opportunity "#12345678901".`);
    await insertEntry(
      "quotedTitle",
      `Opportunity "Say "hi" ${suffix}" status changed to opp-past.`,
    );
    await insertEntry("unparsable", "Something else happened.");
    await insertEntry(
      "alreadyFilled",
      `Linked to opportunity "${title}" as opp-matched.`,
      {
        match: {
          opportunityId: other.id,
          kind: "linked",
          imported: false,
        },
      },
    );

    filled = await fillVolunteerAuditLogMatch(queryRunner, [
      volunteer.id,
      neighbour.id,
    ]);
  });

  afterAll(async () => {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  });

  it("fills every parsable entry without a match", () => {
    expect(filled).toBe(11);
  });

  it("takes the opportunity id from the paired opportunity entry", async () => {
    expect(await matchOf("linkedPaired")).toEqual({
      kind: "linked",
      opportunityId: opportunity.id,
      opportunityTitle: opportunity.title,
      to: "opp-matched",
      imported: false,
    });
    expect(await matchOf("changedFrom")).toEqual({
      kind: "status-changed",
      opportunityId: other.id,
      opportunityTitle: other.title,
      from: "opp-pending",
      to: "opp-active",
    });
  });

  it("ignores a paired entry of another volunteer at the same moment", async () => {
    expect(await matchOf("neighbourSameMoment")).toEqual({
      kind: "linked",
      opportunityTitle: opportunity.title,
      to: "opp-pending",
      imported: false,
    });
  });

  it("leaves the opportunity id out when it can't be recovered", async () => {
    expect(await matchOf("linkedImported")).toEqual({
      kind: "linked",
      opportunityTitle: opportunity.title,
      imported: true,
    });
    expect(await matchOf("removed")).toEqual({
      kind: "removed",
      opportunityTitle: opportunity.title,
      from: "opp-past",
    });
    expect(await matchOf("changedTo")).toEqual({
      kind: "status-changed",
      opportunityTitle: opportunity.title,
      to: "opp-active",
    });
  });

  it("reads the id from a #<id> entry of a deleted opportunity", async () => {
    expect(await matchOf("untitled")).toEqual({
      kind: "removed",
      opportunityId: deletedId,
      from: "opp-matched",
    });
  });

  it("keeps #<digits> as a title when it isn't an id fallback", async () => {
    expect(await matchOf("hashOfTitledOpportunity")).toEqual({
      kind: "removed",
      opportunityTitle: `#${other.id}`,
      from: "opp-matched",
    });
    expect(await matchOf("hashTitle")).toEqual({
      kind: "linked",
      opportunityTitle: hashTitled.title,
      imported: false,
    });
    expect(await matchOf("hashTooLong")).toEqual({
      kind: "linked",
      opportunityTitle: "#12345678901",
      imported: false,
    });
  });

  it("keeps quotes inside the title", async () => {
    expect(await matchOf("quotedTitle")).toEqual({
      kind: "status-changed",
      opportunityTitle: `Say "hi" ${suffix}`,
      to: "opp-past",
    });
  });

  it("leaves unparsable and already filled entries alone", async () => {
    expect(await matchOf("unparsable")).toBeNull();
    expect(await matchOf("alreadyFilled")).toEqual({
      opportunityId: other.id,
      kind: "linked",
      imported: false,
    });
  });
});
