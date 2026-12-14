import { FastifyInstance } from "fastify";
import { DocumentType, UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import Document from "../../../data/entity/document.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { mockDocumentUrl } from "../../../server/utils";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("DELETE /volunteer/:id/doc", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];
  let dealId: number;
  let volunteer: Volunteer;
  let cookie: string;

  const remove = (path: string) =>
    fastify.inject({
      method: "DELETE",
      url: path,
      cookies: { [accessCookieName]: cookie },
    });

  const saveDocument = (type: DocumentType) =>
    fastify.db.documentRepository.save(
      new Document({
        volunteerId: volunteer.id,
        type,
        s3Key: `doc-delete-${suffix}-${type}`,
        originalName: `${type}.pdf`,
        mimeType: "application/pdf",
      }),
    );

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Volunteer", lastName: `DocDel${suffix}` }),
    );
    const coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Coordinator", lastName: `DocDel${suffix}` }),
    );
    personIds.push(volunteerPerson.id, coordinatorPerson.id);

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealId = deal.id;
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId, personId: volunteerPerson.id }),
    );

    const email = `doc-delete-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookie = res.cookies.find((c) => c.name === accessCookieName)!.value;
  });

  afterAll(async () => {
    await fastify.db.documentRepository.delete({ volunteerId: volunteer.id });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: dealId });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.close();
  });

  it("answers 404 NotFoundError when the volunteer has no documents", async () => {
    const res = await remove(`/volunteer/${volunteer.id}/doc`);

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: "NotFoundError",
      message: `Documents for volunteer_id:${volunteer.id} not found.`,
    });
  });

  it("answers 404 NotFoundError when no document has that type", async () => {
    const res = await remove(
      `/volunteer/${volunteer.id}/doc/${DocumentType.PASSPORT_ID}`,
    );

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: "NotFoundError",
      message: `Document of type:${DocumentType.PASSPORT_ID} for volunteer_id:${volunteer.id} not found.`,
    });
  });

  it("deletes the documents of one type", async () => {
    await saveDocument(DocumentType.CGC);

    const res = await remove(
      `/volunteer/${volunteer.id}/doc/${DocumentType.CGC}`,
    );

    expect(res.statusCode).toBe(200);
    expect(
      await fastify.db.documentRepository.countBy({
        volunteerId: volunteer.id,
        type: DocumentType.CGC,
      }),
    ).toBe(0);
  });

  it("deletes all documents of the volunteer", async () => {
    await saveDocument(DocumentType.CGC);
    await saveDocument(DocumentType.PASSPORT_ID);

    const res = await remove(`/volunteer/${volunteer.id}/doc`);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      message: `2 documents for volunteer_id:${volunteer.id} successfully deleted.`,
    });
  });
});

describe("GET /volunteer/:id/doc/download", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let personId: number;
  let cookie: string;
  const realFetch = globalThis.fetch;
  const fetchSpy = vi.fn<typeof fetch>();

  const download = (url: string) =>
    fastify.inject({
      method: "GET",
      url: `/volunteer/1/doc/download?url=${encodeURIComponent(url)}`,
      cookies: { [accessCookieName]: cookie },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Coordinator", lastName: `DocDl${suffix}` }),
    );
    personId = person.id;
    const email = `doc-download-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookie = res.cookies.find((c) => c.name === accessCookieName)!.value;
    globalThis.fetch = fetchSpy;
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await fastify.db.userRepository.delete({ personId });
    await fastify.db.personRepository.delete({ id: personId });
    await fastify.close();
  });

  it("fetches only the mock document, whatever url the caller passes", async () => {
    fetchSpy.mockResolvedValue(new Response("%PDF-mock", { status: 200 }));

    const res = await download("http://127.0.0.1:1/internal");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(mockDocumentUrl);
    expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.body).toBe("%PDF-mock");
    expect(res.headers["content-length"]).toBe("9");
  });

  it("answers 502 CdnUnavailableError when the CDN can't be reached", async () => {
    fetchSpy.mockRejectedValue(new TypeError("fetch failed"));

    const res = await download(mockDocumentUrl);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "CdnUnavailableError" });
  });

  it("answers 502 CdnUnavailableError when the CDN fails", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 404 }));

    const res = await download(mockDocumentUrl);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "CdnUnavailableError" });
  });
});
