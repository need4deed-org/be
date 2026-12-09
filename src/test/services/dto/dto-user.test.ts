import { AgentRoleType } from "need4deed-sdk";
import { describe, expect, it } from "vitest";
import { serializeUserToMeDTO } from "../../../services/dto/dto-user";

describe("serializeUserToMeDTO", () => {
  it("maps all user fields from entity to API shape", () => {
    const user = {
      id: 1,
      personId: 42,
      email: "test@example.com",
      isActive: true,
      role: "admin",
      language: "de",
      timezone: "Europe/Berlin",
      person: {
        firstName: "Ada",
        name: "Ada Lovelace",
        avatarUrl: "https://cdn.example.com/avatar.png",
      },
    };

    const result = serializeUserToMeDTO(user as any);

    expect(result).toEqual({
      id: 1,
      personId: 42,
      email: "test@example.com",
      isActive: true,
      role: "admin",
      firstName: "Ada",
      fullName: "Ada Lovelace",
      avatarUrl: "https://cdn.example.com/avatar.png",
      isoCode: "de",
      timezone: "Europe/Berlin",
      deactivatedAt: null,
    });
  });

  it("falls back to empty strings when person fields are missing", () => {
    const user = {
      id: 2,
      personId: null,
      email: "no-person@example.com",
      isActive: false,
      role: "coordinator",
      language: null,
      timezone: null,
      person: null,
    };

    const result = serializeUserToMeDTO(user as any);

    expect(result.firstName).toBe("");
    expect(result.fullName).toBe("");
    expect(result.avatarUrl).toBe("");
    // personId is nullable: a person-less user must not serialize to 0.
    expect(result.personId).toBeUndefined();
  });

  it("includes agentId in the result when provided", () => {
    const user = {
      id: 4,
      personId: 10,
      email: "agent@example.com",
      isActive: true,
      role: "agent",
      language: "en",
      timezone: "CET",
      person: { firstName: "Bob", name: "Bob Agent", avatarUrl: "" },
    };

    const result = serializeUserToMeDTO(user as any, 99);
    expect(result.agentId).toBe(99);
  });

  it("includes agentMemberships in the result when provided", () => {
    const user = {
      id: 6,
      personId: 12,
      email: "multi-agent@example.com",
      isActive: true,
      role: "agent",
      language: "en",
      timezone: "CET",
      person: { firstName: "Cy", name: "Cy Coordinator", avatarUrl: "" },
    };

    const agentMemberships = [
      { agentId: 1, agentTitle: "RAC One" },
      { agentId: 2, agentTitle: "RAC Two" },
    ];
    const result = serializeUserToMeDTO(user as any, 1, agentMemberships);
    expect(result.agentMemberships).toEqual(agentMemberships);
  });

  it("omits agentMemberships when not provided", () => {
    const user = {
      id: 7,
      personId: 13,
      email: "single-agent@example.com",
      isActive: true,
      role: "agent",
      language: "en",
      timezone: "CET",
      person: { firstName: "Al", name: "Al Agent", avatarUrl: "" },
    };

    const result = serializeUserToMeDTO(user as any, 1);
    expect(result.agentMemberships).toBeUndefined();
    expect(result.organizationMemberships).toBeUndefined();
  });

  it("includes organizationMemberships in the result when provided", () => {
    const user = {
      id: 8,
      personId: 14,
      email: "traeger@example.com",
      isActive: true,
      role: "agent",
      language: "en",
      timezone: "CET",
      person: { firstName: "Tr", name: "Tr Manager", avatarUrl: "" },
    };

    const organizationMemberships = [
      {
        organizationId: 5,
        organizationTitle: "Club Dialog",
        role: AgentRoleType.MANAGER,
      },
    ];
    const result = serializeUserToMeDTO(
      user as any,
      undefined,
      [],
      undefined,
      organizationMemberships,
    );
    expect(result.organizationMemberships).toEqual(organizationMemberships);
  });

  it("omits agentId when not provided", () => {
    const user = {
      id: 5,
      personId: 11,
      email: "vol@example.com",
      isActive: true,
      role: "volunteer",
      language: "en",
      timezone: "CET",
      person: { firstName: "Eve", name: "Eve Vol", avatarUrl: "" },
    };

    const result = serializeUserToMeDTO(user as any);
    expect(result.agentId).toBeUndefined();
  });

  it("falls back to default isoCode 'en' and timezone 'CET' when not set", () => {
    const user = {
      id: 3,
      email: "defaults@example.com",
      isActive: true,
      role: "user",
      language: null,
      timezone: null,
      person: { firstName: "Sam", name: "Sam Smith", avatarUrl: "" },
    };

    const result = serializeUserToMeDTO(user as any);
    expect(result.isoCode).toBe("en");
    expect(result.timezone).toBe("CET");
  });
});
