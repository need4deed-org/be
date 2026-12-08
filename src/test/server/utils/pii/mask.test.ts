import {
  DocumentStatusType,
  EntityTableName,
  OpportunityStatusType,
  UserRole,
  VolunteerStateCGCType,
} from "need4deed-sdk";
import { describe, expect, it } from "vitest";
import Comment from "../../../../data/entity/comment.entity";
import Address from "../../../../data/entity/location/address.entity";
import Accompanying from "../../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../../data/entity/person.entity";
import Volunteer from "../../../../data/entity/volunteer/volunteer.entity";
import { maskPii, maskString } from "../../../../server/utils/pii/mask";
import { CallerVisibility } from "../../../../server/utils/pii/visible-persons";

const MASKED = /^[a-z]\*\*\*$/;

// Build a CallerVisibility from the few fields a given test cares about.
const ctx = (
  p: Partial<{
    userId: number;
    role: UserRole;
    personIds: number[];
    opportunityIds: number[];
    agentIds: number[];
    matchedAgentIds: number[];
    orgScopeAgentIds: number[];
  }> = {},
): CallerVisibility => ({
  userId: p.userId ?? 0,
  role: p.role ?? UserRole.USER,
  personIds: new Set(p.personIds ?? []),
  opportunityIds: new Set(p.opportunityIds ?? []),
  agentIds: new Set(p.agentIds ?? []),
  matchedAgentIds: new Set(p.matchedAgentIds ?? []),
  ownerAgentIds: new Set(),
  orgScopeAgentIds: new Set(p.orgScopeAgentIds ?? []),
});

const makePerson = (id: number): Person =>
  Object.assign(new Person(), {
    id,
    firstName: "John",
    lastName: "Doe",
    email: "john@example.de",
  });

const makeAddress = (
  street: string,
  postcode?: { latitude: number; longitude: number },
): Address =>
  Object.assign(new Address(), {
    street,
    city: "Berlin",
    ...(postcode ? { postcode } : {}),
  });

const makeAccompanying = (): Accompanying =>
  Object.assign(new Accompanying(), {
    name: "Refugee Name",
    address: "Hidden St 5",
    phone: "+49 30 111",
    email: "refugee@example.de",
  });

const makeComment = (over: Partial<Comment> = {}): Comment =>
  Object.assign(new Comment(), {
    id: 1,
    text: "internal note about someone",
    userId: 9,
    entityType: EntityTableName.OPPORTUNITY,
    entityId: 5,
    user: { role: UserRole.AGENT },
    ...over,
  });

describe("maskString", () => {
  it("returns a random char + '***' (hides length and first letter)", () => {
    expect(maskString()).toMatch(MASKED);
  });
});

describe("maskPii", () => {
  it("masks a Person not in the visible set", () => {
    const p = makePerson(2);
    maskPii(p, ctx({ personIds: [1] }));
    expect(p.firstName).toMatch(MASKED);
    expect(p.lastName).toMatch(MASKED);
    expect(p.email).toMatch(MASKED);
  });

  it("leaves a visible Person untouched", () => {
    const p = makePerson(1);
    maskPii(p, ctx({ personIds: [1] }));
    expect(p.firstName).toBe("John");
    expect(p.email).toBe("john@example.de");
  });

  it("masks a hidden Person's address but keeps a visible Person's address", () => {
    const hidden = makePerson(2);
    hidden.address = makeAddress("Main 1");
    const visible = makePerson(1);
    visible.address = makeAddress("Side 2");

    maskPii([hidden, visible], ctx({ personIds: [1] }));

    expect(hidden.address.street).toMatch(MASKED);
    expect(visible.address.street).toBe("Side 2");
  });

  it("masks a hidden person's postcode lat/lon but keeps a visible person's coordinates (be#661)", () => {
    const sharedPostcode = { latitude: 52.52, longitude: 13.405 };
    const hidden = makePerson(2);
    hidden.address = makeAddress("Main 1", sharedPostcode);
    const visible = makePerson(1);
    visible.address = makeAddress("Side 2", sharedPostcode);

    maskPii([hidden, visible], ctx({ personIds: [1] }));

    expect(hidden.address.postcode.latitude).toBeNull();
    expect(hidden.address.postcode.longitude).toBeNull();
    // The same Postcode row/object is shared by both addresses — masking the
    // hidden one must not mutate the shared reference and blank the visible
    // person's coordinates too.
    expect(visible.address.postcode.latitude).toBe(52.52);
    expect(visible.address.postcode.longitude).toBe(13.405);
    expect(sharedPostcode.latitude).toBe(52.52);
  });

  it("keeps a shared Address unmasked for a visible co-resident, regardless of walk order (be#974 review)", () => {
    // Address.person is a real OneToMany — TypeORM's relation loader returns
    // the *same* Address object for every Person row referencing it, so two
    // co-residents sharing one address literally share one JS object.
    const sharedAddress = makeAddress("Shared House 1", {
      latitude: 52.52,
      longitude: 13.405,
    });
    const hidden = makePerson(2);
    hidden.address = sharedAddress;
    const visible = makePerson(1);
    visible.address = sharedAddress;

    // Hidden person walked first: must not mask the address the visible
    // co-resident is also entitled to see.
    maskPii([hidden, visible], ctx({ personIds: [1] }));
    expect(sharedAddress.street).toBe("Shared House 1");
    expect(sharedAddress.postcode.latitude).toBe(52.52);
    expect(sharedAddress.postcode.longitude).toBe(13.405);
  });

  it("keeps a shared Address unmasked for a visible co-resident when walked visible-first too", () => {
    const sharedAddress = makeAddress("Shared House 2", {
      latitude: 48.13,
      longitude: 11.58,
    });
    const hidden = makePerson(2);
    hidden.address = sharedAddress;
    const visible = makePerson(1);
    visible.address = sharedAddress;

    maskPii([visible, hidden], ctx({ personIds: [1] }));
    expect(sharedAddress.street).toBe("Shared House 2");
    expect(sharedAddress.postcode.latitude).toBe(48.13);
    expect(sharedAddress.postcode.longitude).toBe(11.58);
  });

  it("masks a standalone Address (not under a Person/Agent) and leaves non-PII fields", () => {
    const agentLike = {
      id: 5,
      title: "Center",
      address: makeAddress("Haupt 3"),
    };
    maskPii(agentLike, ctx({ personIds: [1] }));
    expect(agentLike.address.street).toMatch(MASKED);
    expect(agentLike.title).toBe("Center");
  });

  it("masks an Agent's address when the caller has no visibility into that agent", () => {
    const agent = Object.assign(new Agent(), {
      id: 5,
      title: "Center",
      address: makeAddress("Haupt 3"),
    });
    maskPii(agent, ctx({ agentIds: [1] }));
    expect(agent.address.street).toMatch(MASKED);
    expect(agent.title).toBe("Center");
  });

  describe("an opportunity's own address", () => {
    const makeOpportunity = () =>
      Object.assign(new Opportunity(), {
        id: 7,
        address: Object.assign(makeAddress("Event Platz 1"), {
          postcode: { value: "10247", latitude: 52.51, longitude: 13.45 },
        }),
      });

    it("stays unmasked for a caller who can see the opportunity", () => {
      const opportunity = makeOpportunity();
      maskPii(opportunity, ctx({ opportunityIds: [7] }));
      expect(opportunity.address.street).toBe("Event Platz 1");
      expect(opportunity.address.city).toBe("Berlin");
    });

    it("masks street, city and coordinates but keeps the postcode value for anyone else", () => {
      const opportunity = makeOpportunity();
      maskPii(
        opportunity,
        ctx({ role: UserRole.VOLUNTEER, opportunityIds: [8] }),
      );
      expect(opportunity.address.street).toMatch(MASKED);
      expect(opportunity.address.city).toMatch(MASKED);
      expect(opportunity.address.postcode).toMatchObject({
        value: "10247",
        latitude: null,
        longitude: null,
      });
    });
  });

  it("leaves an Agent's own address unmasked when the caller has visibility into that agent", () => {
    const agent = Object.assign(new Agent(), {
      id: 5,
      title: "Center",
      address: makeAddress("Haupt 3"),
    });
    maskPii(agent, ctx({ agentIds: [5] }));
    expect(agent.address.street).toBe("Haupt 3");
  });

  describe("agent (RAC) title and address for a VOLUNTEER (be#1039)", () => {
    const makeAgent = (): Agent =>
      Object.assign(new Agent(), {
        id: 5,
        title: "Center",
        address: makeAddress("Haupt 3"),
        district: { id: 3, title: "Mitte" },
      });

    it("masks the title and address of an agent the volunteer isn't matched to", () => {
      const agent = makeAgent();
      maskPii(agent, ctx({ role: UserRole.VOLUNTEER, matchedAgentIds: [6] }));
      expect(agent.title).toMatch(MASKED);
      expect(agent.address.street).toMatch(MASKED);
      // District isn't PII (the opportunity's own district is public).
      expect(agent.district.title).toBe("Mitte");
    });

    it("leaves the title and address of an agent the volunteer is matched to", () => {
      const agent = makeAgent();
      maskPii(agent, ctx({ role: UserRole.VOLUNTEER, matchedAgentIds: [5] }));
      expect(agent.title).toBe("Center");
      expect(agent.address.street).toBe("Haupt 3");
    });

    it("masks the title the same way for every opportunity sharing one Agent instance", () => {
      const agent = makeAgent();
      const opportunities = [
        { id: 1, agent },
        { id: 2, agent },
      ];
      maskPii(opportunities, ctx({ role: UserRole.VOLUNTEER }));
      expect(opportunities[0].agent.title).toMatch(MASKED);
      expect(opportunities[1].agent.title).toBe(opportunities[0].agent.title);
    });

    it("keeps agent titles for other non-privileged roles", () => {
      const agent = makeAgent();
      maskPii(agent, ctx({ role: UserRole.AGENT, agentIds: [6] }));
      expect(agent.title).toBe("Center");
      expect(agent.address.street).toMatch(MASKED);
    });
  });

  describe("postcode", () => {
    const withPostcode = (street: string) =>
      Object.assign(makeAddress(street), {
        postcode: { value: "10115", latitude: 52.5, longitude: 13.4 },
      });
    const makeAgent = (id: number) =>
      Object.assign(new Agent(), { id, address: withPostcode("Agent St 1") });
    const makeOpportunity = (id: number) =>
      Object.assign(new Opportunity(), {
        id,
        deal: { postcode: { value: "12043", latitude: 52.4, longitude: 13.4 } },
      });

    it("hides a hidden agent's postcode value", () => {
      const agent = makeAgent(7);
      maskPii(agent, ctx({ role: UserRole.VOLUNTEER }));
      expect(agent.address.postcode).toMatchObject({
        value: null,
        latitude: null,
      });
    });

    it("keeps the postcode of an agent the caller belongs to or is matched to", () => {
      const own = makeAgent(7);
      const matched = makeAgent(8);
      maskPii(own, ctx({ role: UserRole.AGENT, agentIds: [7] }));
      maskPii(matched, ctx({ role: UserRole.VOLUNTEER, matchedAgentIds: [8] }));
      expect(own.address.postcode.value).toBe("10115");
      expect(matched.address.postcode.value).toBe("10115");
    });

    it("keeps a hidden person's postcode value (only coordinates are hidden)", () => {
      const person = Object.assign(makePerson(2), {
        address: withPostcode("Person St 1"),
      });
      maskPii(person, ctx({ personIds: [1] }));
      expect(person.address.postcode).toMatchObject({
        value: "10115",
        latitude: null,
      });
    });

    it("hides a hidden opportunity's location postcode and keeps a visible one's", () => {
      const hidden = makeOpportunity(5);
      const visible = makeOpportunity(6);
      maskPii([hidden, visible], ctx({ opportunityIds: [6] }));
      expect(hidden.deal.postcode).toMatchObject({
        value: null,
        latitude: null,
      });
      expect(visible.deal.postcode.value).toBe("12043");
    });
  });

  it("leaves reference-like objects untouched and recurses to nested PII", () => {
    const graph = {
      id: 7,
      district: { id: 3, title: "Mitte" },
      volunteers: [{ id: 9, person: makePerson(2) }],
    };
    maskPii(graph, ctx());
    expect(graph.district.title).toBe("Mitte");
    expect(graph.volunteers[0].person.firstName).toMatch(MASKED);
  });

  it("is cycle-safe", () => {
    const p = makePerson(2);
    const wrapper: { person: Person; self?: unknown } = { person: p };
    (p as unknown as { back: unknown }).back = wrapper; // introduce a cycle
    expect(() => maskPii(wrapper, ctx({ personIds: [1] }))).not.toThrow();
    expect(p.firstName).toMatch(MASKED);
  });

  describe("accompanying", () => {
    it("masks an opportunity's accompanying when the opportunity isn't visible", () => {
      const opp = Object.assign(new Opportunity(), {
        id: 5,
        accompanying: makeAccompanying(),
      });
      maskPii(opp, ctx({ opportunityIds: [] }));
      expect(opp.accompanying!.name).toMatch(MASKED);
      expect(opp.accompanying!.address).toMatch(MASKED);
      expect(opp.accompanying!.phone).toMatch(MASKED);
      expect(opp.accompanying!.email).toMatch(MASKED);
    });

    it("leaves accompanying when the opportunity is visible", () => {
      const opp = Object.assign(new Opportunity(), {
        id: 5,
        accompanying: makeAccompanying(),
      });
      maskPii(opp, ctx({ opportunityIds: [5] }));
      expect(opp.accompanying!.name).toBe("Refugee Name");
      expect(opp.accompanying!.address).toBe("Hidden St 5");
    });

    const hiddenAppointment = (
      status: OpportunityStatusType = OpportunityStatusType.SEARCHING,
    ) =>
      Object.assign(new Opportunity(), {
        id: 5,
        status,
        accompanying: Object.assign(makeAccompanying(), {
          postcode: {
            id: 7,
            value: "12043",
            latitude: 52.48,
            longitude: 13.43,
            districtPostcode: [{ id: 1, districtId: 3 }],
          },
        }),
      });

    it("shows a volunteer the appointment postcode of an opportunity that isn't visible, without coordinates", () => {
      const opp = hiddenAppointment();
      maskPii(opp, ctx({ role: UserRole.VOLUNTEER, opportunityIds: [] }));
      expect(opp.accompanying!.postcode).toMatchObject({
        value: "12043",
        latitude: null,
        longitude: null,
        districtPostcode: [{ id: 1, districtId: 3 }],
      });
      expect(opp.accompanying!.address).toMatch(MASKED);
    });

    it.each([
      OpportunityStatusType.NEW,
      OpportunityStatusType.ACTIVE,
      OpportunityStatusType.INACTIVE,
      OpportunityStatusType.PAST,
    ])(
      "hides a volunteer the appointment postcode of a %s opportunity that isn't visible",
      (status) => {
        const opp = hiddenAppointment(status);
        maskPii(opp, ctx({ role: UserRole.VOLUNTEER, opportunityIds: [] }));
        expect(opp.accompanying!.postcode!.value).toBeNull();
        // Map pins come from these coordinates for any status (be#1283).
        expect(opp.accompanying!.postcode!.latitude).toBeNull();
        expect(opp.accompanying!.postcode!.longitude).toBeNull();
      },
    );

    it.each([UserRole.USER, UserRole.AGENT])(
      "hides the appointment postcode of an opportunity that isn't visible from a %s caller, keeping its district link",
      (role) => {
        const opp = hiddenAppointment();
        maskPii(opp, ctx({ role, opportunityIds: [] }));
        expect(opp.accompanying!.postcode).toMatchObject({
          value: null,
          latitude: null,
          longitude: null,
          districtPostcode: [{ id: 1, districtId: 3 }],
        });
      },
    );

    it("keeps the appointment postcode when the opportunity is visible", () => {
      const opp = Object.assign(new Opportunity(), {
        id: 5,
        accompanying: Object.assign(makeAccompanying(), {
          postcode: { id: 7, value: "12043" },
        }),
      });
      maskPii(opp, ctx({ opportunityIds: [5] }));
      expect(opp.accompanying!.postcode!.value).toBe("12043");
    });
  });

  describe("comments", () => {
    it("masks a comment whose parent entity isn't visible and the caller didn't author", () => {
      const c = makeComment();
      maskPii(c, ctx({ userId: 1, opportunityIds: [] }));
      expect(c.text).toMatch(MASKED);
    });

    it("leaves a comment on a visible opportunity authored by a non-coordinator", () => {
      const c = makeComment({ user: { role: UserRole.AGENT } as never });
      maskPii(c, ctx({ userId: 1, opportunityIds: [5] }));
      expect(c.text).toBe("internal note about someone");
    });

    it("masks a COORDINATOR-authored comment even on a visible opportunity", () => {
      const c = makeComment({ user: { role: UserRole.COORDINATOR } as never });
      maskPii(c, ctx({ userId: 1, opportunityIds: [5] }));
      expect(c.text).toMatch(MASKED);
    });

    it("leaves a comment the caller authored, regardless of entity visibility", () => {
      const c = makeComment({
        userId: 7,
        user: { role: UserRole.COORDINATOR } as never,
      });
      maskPii(c, ctx({ userId: 7, opportunityIds: [] }));
      expect(c.text).toBe("internal note about someone");
    });

    it("leaves a comment on a visible agent entity", () => {
      const c = makeComment({
        entityType: EntityTableName.AGENT,
        entityId: 3,
        user: { role: UserRole.AGENT } as never,
      });
      maskPii(c, ctx({ userId: 1, agentIds: [3] }));
      expect(c.text).toBe("internal note about someone");
    });

    it("masks a comment on an agent the volunteer is only matched through (be#1039)", () => {
      const c = makeComment({
        entityType: EntityTableName.AGENT,
        entityId: 5,
      });
      maskPii(c, ctx({ role: UserRole.VOLUNTEER, matchedAgentIds: [5] }));
      expect(c.text).toMatch(MASKED);
    });

    it("defaults a missing author role to USER, so entity visibility decides", () => {
      const visibleParent = makeComment({ user: undefined });
      maskPii(visibleParent, ctx({ userId: 1, opportunityIds: [5] }));
      expect(visibleParent.text).toBe("internal note about someone");

      const hiddenParent = makeComment({ user: undefined });
      maskPii(hiddenParent, ctx({ userId: 1, opportunityIds: [] }));
      expect(hiddenParent.text).toMatch(MASKED);
    });

    it("masks a comment on a non-opportunity/agent entity (conservative)", () => {
      const c = makeComment({
        entityType: EntityTableName.VOLUNTEER,
        entityId: 3,
        user: { role: UserRole.AGENT } as never,
      });
      maskPii(c, ctx({ userId: 1, opportunityIds: [5], agentIds: [3] }));
      expect(c.text).toMatch(MASKED);
    });
  });

  describe("Volunteer sensitive fields", () => {
    const makeVolunteer = (personId: number, ownerAgentId: number | null) =>
      Object.assign(new Volunteer(), {
        id: 10,
        personId,
        ownerAgentId,
        person: makePerson(personId),
        infoAbout: "Lives near Alexanderplatz",
        infoExperience: "Tutored kids for 3 years",
        statusCGC: DocumentStatusType.YES,
        statusVaccination: DocumentStatusType.YES,
        statusCGCDate: new Date("2026-01-10"),
        statusCGCApplicationDate: new Date("2026-01-01"),
        statusVaccinationDate: new Date("2026-02-15"),
        statusCgcProcess: VolunteerStateCGCType.UPLOADED,
      });

    it("blanks notes, CGC, and vaccination data when visible solely through Träger org scope", () => {
      const v = makeVolunteer(2, 42);
      maskPii(v, ctx({ personIds: [1], orgScopeAgentIds: [42] }));
      expect(v.infoAbout).toBe("");
      expect(v.infoExperience).toBe("");
      expect(v.statusCGC).toBe(DocumentStatusType.UNDEFINED);
      expect(v.statusVaccination).toBe(DocumentStatusType.UNDEFINED);
      expect(v.statusCGCDate).toBeNull();
      expect(v.statusCGCApplicationDate).toBeNull();
      expect(v.statusVaccinationDate).toBeNull();
      expect(v.statusCgcProcess).toBeUndefined();
      expect(v.person.firstName).toMatch(MASKED);
    });

    it("keeps notes, CGC, and vaccination data for a plain NGO reading a pool or sharing-peer volunteer", () => {
      const poolVol = makeVolunteer(2, null);
      maskPii(
        poolVol,
        ctx({ role: UserRole.AGENT, personIds: [1], agentIds: [10] }),
      );
      expect(poolVol.infoAbout).toBe("Lives near Alexanderplatz");
      expect(poolVol.infoExperience).toBe("Tutored kids for 3 years");
      expect(poolVol.statusCGC).toBe(DocumentStatusType.YES);
      expect(poolVol.statusVaccination).toBe(DocumentStatusType.YES);
      expect(poolVol.statusCGCDate).toEqual(new Date("2026-01-10"));
      expect(poolVol.statusCGCApplicationDate).toEqual(new Date("2026-01-01"));
      expect(poolVol.statusVaccinationDate).toEqual(new Date("2026-02-15"));
      expect(poolVol.statusCgcProcess).toBe(VolunteerStateCGCType.UPLOADED);
      expect(poolVol.person.firstName).toMatch(MASKED);

      const sharingPeerVol = makeVolunteer(3, 99);
      maskPii(
        sharingPeerVol,
        ctx({
          role: UserRole.AGENT,
          personIds: [1],
          agentIds: [10],
          orgScopeAgentIds: [42],
        }),
      );
      expect(sharingPeerVol.infoAbout).toBe("Lives near Alexanderplatz");
      expect(sharingPeerVol.infoExperience).toBe("Tutored kids for 3 years");
      expect(sharingPeerVol.statusCGC).toBe(DocumentStatusType.YES);
      expect(sharingPeerVol.statusVaccination).toBe(DocumentStatusType.YES);
      expect(sharingPeerVol.person.firstName).toMatch(MASKED);
    });

    it("keeps notes, CGC, and vaccination data when the volunteer's person is visible", () => {
      const v = makeVolunteer(1, 42);
      maskPii(v, ctx({ personIds: [1], orgScopeAgentIds: [42] }));
      expect(v.infoAbout).toBe("Lives near Alexanderplatz");
      expect(v.infoExperience).toBe("Tutored kids for 3 years");
      expect(v.statusCGC).toBe(DocumentStatusType.YES);
      expect(v.statusVaccination).toBe(DocumentStatusType.YES);
      expect(v.statusCGCDate).toEqual(new Date("2026-01-10"));
      expect(v.statusCgcProcess).toBe(VolunteerStateCGCType.UPLOADED);
      expect(v.person.firstName).toBe("John");
    });
  });
});
