import { FastifyInstance } from "fastify";
import { ApiSitePageContent, Lang, SitePage, UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import type { CdnStorage } from "../../../services/cdn-storage";
import { randomNumericSuffix } from "../../random";

const bucket = vi.hoisted(() => ({
  files: new Map<string, string>(),
  enabled: true,
}));

vi.mock("../../../services/cdn-storage", () => ({
  getCdnStorage: (): CdnStorage | null =>
    bucket.enabled
      ? {
          read: async (key) => bucket.files.get(key) ?? null,
          write: async (key, body) => {
            bucket.files.set(key, body);
          },
        }
      : null,
}));

const PASSWORD = "test_password";
const PAGE_KEY = "site-pages/appreciation.json";
const URL = `/site-page/${SitePage.APPRECIATION}`;

const both = <T extends object>(text: T) =>
  ({ [Lang.DE]: { ...text }, [Lang.EN]: { ...text } }) as Record<Lang, T>;

const content = (): ApiSitePageContent => ({
  page: both({ title: "Wertschätzung", intro: "Danke" }),
  sections: [
    {
      id: "thanks",
      text: both({ heading: "Danke sagen" }),
      items: [
        { id: "card", text: both({ title: "Karte", body: "Eine Karte" }) },
      ],
    },
  ],
});

describe("site pages", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const emails: string[] = [];
  const cookies: Partial<Record<UserRole, string>> = {};

  const login = async (role: UserRole) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "SitePage", lastName: `${role}${suffix}` }),
    );
    const email = `site-page-${role}-${suffix}@test.need4deed.org`;
    emails.push(email);
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person.id,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return res.cookies.find((c) => c.name === accessCookieName)
      ?.value as string;
  };

  const get = () => fastify.inject({ method: "GET", url: URL });

  const put = async (body: object, role = UserRole.ADMIN, version?: string) =>
    fastify.inject({
      method: "PUT",
      url: URL,
      cookies: { [accessCookieName]: cookies[role] as string },
      payload: {
        version: version ?? (await get()).json().data.version,
        content: body,
      },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    cookies[UserRole.ADMIN] = await login(UserRole.ADMIN);
    cookies[UserRole.COORDINATOR] = await login(UserRole.COORDINATOR);
  });

  afterAll(async () => {
    const users = await fastify.db.userRepository.find({
      where: { email: In(emails) },
    });
    await fastify.db.userRepository.remove(users);
    await fastify.db.personRepository.delete({
      id: In(users.map((u) => u.personId)),
    });
    await fastify.close();
  });

  beforeEach(() => {
    bucket.enabled = true;
    bucket.files.clear();
  });

  it("is public and has no content until saved", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      page: SitePage.APPRECIATION,
      editable: true,
      content: null,
    });
  });

  it("treats a broken stored file as no content", async () => {
    bucket.files.set(PAGE_KEY, JSON.stringify({ page: "nope" }));
    expect((await get()).json().data.content).toBeNull();
  });

  it("saves for admins, keeps the old file in history and serves the new text", async () => {
    bucket.files.set(PAGE_KEY, JSON.stringify(content()));
    const changed = content();
    changed.page[Lang.EN].title = "Appreciation";

    const res = await put(changed);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      content: changed,
      cdnCacheSeconds: 300,
    });
    expect(JSON.parse(bucket.files.get(PAGE_KEY)!)).toEqual(changed);
    const history = [...bucket.files.keys()].filter((key) =>
      key.startsWith("site-pages/_history/appreciation/"),
    );
    expect(history).toHaveLength(1);
    expect(JSON.parse(bucket.files.get(history[0])!)).toEqual(content());
    expect((await get()).json().data.content).toEqual(changed);
  });

  it("is not for coordinators or the public", async () => {
    expect((await put(content(), UserRole.COORDINATOR)).statusCode).toBe(403);
    const anonymous = await fastify.inject({
      method: "PUT",
      url: URL,
      payload: { version: "x", content: content() },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(bucket.files.has(PAGE_KEY)).toBe(false);
  });

  it("refuses a save based on an outdated version", async () => {
    const res = await put(content(), UserRole.ADMIN, "outdated");
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("version_conflict");
  });

  it("lets only one of two simultaneous saves through", async () => {
    const { version } = (await get()).json().data;
    const results = await Promise.all([
      put(content(), UserRole.ADMIN, version),
      put(content(), UserRole.ADMIN, version),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it("refuses to save without CDN write access", async () => {
    bucket.enabled = false;
    const res = await put(content(), UserRole.ADMIN, "any");
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("not_editable");
  });

  it.each([
    [
      "duplicate section id",
      (c: ApiSitePageContent) =>
        c.sections.push(structuredClone(c.sections[0])),
      { code: "duplicate_id", sectionId: "thanks" },
    ],
    [
      "duplicate item id",
      (c: ApiSitePageContent) =>
        c.sections[0].items.push(structuredClone(c.sections[0].items[0])),
      { code: "duplicate_id", sectionId: "thanks", itemId: "card" },
    ],
    [
      "blank page title",
      (c: ApiSitePageContent) => (c.page[Lang.EN].title = " "),
      { code: "blank_page_text", field: "title", lang: Lang.EN },
    ],
    [
      "blank heading",
      (c: ApiSitePageContent) => (c.sections[0].text[Lang.DE].heading = ""),
      {
        code: "blank_heading",
        sectionId: "thanks",
        field: "heading",
        lang: Lang.DE,
      },
    ],
    [
      "section without items",
      (c: ApiSitePageContent) => (c.sections[0].items = []),
      { code: "missing_items", sectionId: "thanks" },
    ],
    [
      "blank item title",
      (c: ApiSitePageContent) =>
        (c.sections[0].items[0].text[Lang.EN].title = ""),
      {
        code: "blank_title",
        sectionId: "thanks",
        itemId: "card",
        field: "title",
        lang: Lang.EN,
      },
    ],
    [
      "blank item body",
      (c: ApiSitePageContent) =>
        (c.sections[0].items[0].text[Lang.DE].body = "  "),
      {
        code: "blank_body",
        sectionId: "thanks",
        itemId: "card",
        field: "body",
        lang: Lang.DE,
      },
    ],
  ])("refuses a %s", async (_name, change, expected) => {
    const body = content();
    change(body);
    const res = await put(body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject(expected);
    expect(bucket.files.has(PAGE_KEY)).toBe(false);
  });

  it("refuses content with a missing language", async () => {
    const body = content() as unknown as { page: Record<string, unknown> };
    delete body.page[Lang.EN];
    expect((await put(body)).statusCode).toBe(400);
  });
});
