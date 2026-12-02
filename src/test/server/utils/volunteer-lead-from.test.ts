import { EntityTableName } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import LeadFrom from "../../../data/entity/lead.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import Person from "../../../data/entity/person.entity";
import StatisticsEvent, {
  LEAD_FROM_METRIC,
} from "../../../data/entity/statistics-event.entity";
import Timeline from "../../../data/entity/timeline.entity";
import User from "../../../data/entity/user.entity";
import VolunteerLeadFrom from "../../../data/entity/volunteer/volunteer-lead-from.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { changeVolunteerLeadFrom } from "../../../server/utils/data/volunteer-lead-from";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

describe("volunteer lead sources", () => {
  let first: LeadFrom;
  let second: LeadFrom;
  let volunteer: Volunteer;
  let actor: User;
  const timelineScope = () => ({
    targetEntityId: volunteer.id,
    targetEntityType: EntityTableName.VOLUNTEER,
    contentEntityType: EntityTableName.LEAD,
  });

  const events = () =>
    dataSource.getRepository(StatisticsEvent).findBy({
      metric: LEAD_FROM_METRIC,
      valueKey: In([String(first.id), String(second.id)]),
    });

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    const suffix = randomNumericSuffix();
    const repo = dataSource.getRepository(LeadFrom);
    first = await repo.save(
      new LeadFrom({ title: `Lead A ${suffix}`, count: 3 }),
    );
    second = await repo.save(
      new LeadFrom({ title: `Lead B ${suffix}`, count: 0 }),
    );
    const postcode = await firstSeeded(dataSource.getRepository(Postcode));
    const person = await dataSource.manager.save(
      new Person({ firstName: "Lead test" }),
    );
    const deal = await dataSource.manager.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    actor = await dataSource.manager.save(
      new User({ email: `lead-test-${suffix}@example.org`, password: "" }),
    );
    volunteer = await dataSource.manager.save(
      new Volunteer({
        personId: person.id,
        dealId: deal.id,
        isLeadFromStatisticsEligible: true,
      }),
    );
  });

  afterAll(async () => {
    await dataSource.manager.delete(User, actor.id);
    await dataSource.manager.delete(Timeline, timelineScope());
    await dataSource.manager.delete(Volunteer, volunteer.id);
    await dataSource.manager.delete(Deal, volunteer.dealId);
    await dataSource.manager.delete(Person, volunteer.personId);
    const ids = [String(first.id), String(second.id)];
    await dataSource
      .getRepository(StatisticsEvent)
      .delete({ metric: LEAD_FROM_METRIC, valueKey: In(ids) });
    await dataSource
      .getRepository(LeadFrom)
      .delete({ id: In([first.id, second.id]) });
  });

  it("applies ordered changes to linked statistics and rolls back an invalid batch", async () => {
    await expect(
      changeVolunteerLeadFrom(volunteer.id, actor.id, [
        { action: "add", optionId: first.id },
        { action: "add", optionId: first.id },
      ]),
    ).rejects.toThrow("already saved");
    expect(await events()).toHaveLength(0);
    expect(
      await dataSource.manager.findBy(VolunteerLeadFrom, {
        volunteerId: volunteer.id,
      }),
    ).toHaveLength(0);

    const repo = dataSource.getRepository(LeadFrom);
    await changeVolunteerLeadFrom(volunteer.id, actor.id, [
      { action: "add", optionId: first.id },
      { action: "correct", previousOptionId: first.id, optionId: second.id },
    ]);
    expect((await repo.findOneByOrFail({ id: first.id })).count).toBe(3);
    expect((await repo.findOneByOrFail({ id: second.id })).count).toBe(1);

    expect(await events()).toEqual([
      expect.objectContaining({
        valueKey: String(second.id),
        occurredAt: volunteer.createdAt,
      }),
    ]);
    expect(
      (await dataSource.manager.findBy(Timeline, timelineScope())).map(
        ({ content }) => content,
      ),
    ).toEqual(
      expect.arrayContaining([
        `Lead source added "${first.title}" (#${first.id}) by user #${actor.id}.`,
        `Lead source corrected from "${first.title}" (#${first.id}) to "${second.title}" (#${second.id}) by user #${actor.id}.`,
      ]),
    );

    await changeVolunteerLeadFrom(volunteer.id, actor.id, [
      { action: "remove", optionId: second.id },
    ]);
    expect(await events()).toHaveLength(0);
    expect((await repo.findOneByOrFail({ id: second.id })).count).toBe(0);
  });

  it("keeps ineligible edits profile-only and preserves counted events on volunteer deletion", async () => {
    await dataSource.manager.update(Volunteer, volunteer.id, {
      isLeadFromStatisticsEligible: false,
    });
    await changeVolunteerLeadFrom(volunteer.id, actor.id, [
      { action: "add", optionId: first.id },
      { action: "correct", previousOptionId: first.id, optionId: second.id },
    ]);
    expect(await events()).toHaveLength(0);
    expect(
      await dataSource.manager.findBy(VolunteerLeadFrom, {
        volunteerId: volunteer.id,
      }),
    ).toEqual([
      expect.objectContaining({
        leadFromId: second.id,
        statisticsEventId: null,
      }),
    ]);
    await changeVolunteerLeadFrom(volunteer.id, actor.id, [
      { action: "remove", optionId: second.id },
    ]);
    await dataSource.manager.update(Volunteer, volunteer.id, {
      isLeadFromStatisticsEligible: true,
    });
    await changeVolunteerLeadFrom(volunteer.id, actor.id, [
      { action: "add", optionId: first.id },
    ]);
    await expect(
      dataSource.manager.delete(LeadFrom, first.id),
    ).rejects.toThrow();
    await dataSource.manager.delete(Volunteer, volunteer.id);
    expect(
      await dataSource.manager.findBy(VolunteerLeadFrom, {
        volunteerId: volunteer.id,
      }),
    ).toHaveLength(0);
    expect(await events()).toEqual([
      expect.objectContaining({ valueKey: String(first.id) }),
    ]);
    expect(
      (await dataSource.manager.findOneByOrFail(LeadFrom, { id: first.id }))
        .count,
    ).toBe(4);
  });
});
