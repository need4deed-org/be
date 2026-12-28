import { DocumentType } from "need4deed-sdk";
import { describe, expect, it, vi } from "vitest";
import Document from "../../../data/entity/document.entity";
import { documentSerializer } from "../../../services/dto/dto-document";

vi.mock("../../../server/utils", () => ({
  getDocumentUrl: vi.fn((key: string) => `https://cdn.example.com/${key}`),
}));

describe("documentSerializer", () => {
  it("maps all document fields and builds the URL from s3Key", () => {
    const doc = new Document({
      id: 3,
      volunteerId: 7,
      type: DocumentType.CGC,
      originalName: "certificate.pdf",
      s3Key: "docs/user-1/certificate.pdf",
      mimeType: "application/pdf",
      createdAt: new Date("2025-01-15"),
    });

    const result = documentSerializer(doc);

    expect(result).toEqual({
      id: 3,
      type: DocumentType.CGC,
      originalName: "certificate.pdf",
      url: "https://cdn.example.com/docs/user-1/certificate.pdf",
      mimeType: "application/pdf",
      createdAt: doc.createdAt,
    });
  });

  it("returns an empty URL when volunteerId is null", async () => {
    const { getDocumentUrl } = await import("../../../server/utils");
    vi.mocked(getDocumentUrl).mockClear();
    const doc = new Document({
      id: 5,
      volunteerId: null,
      type: DocumentType.CGC,
      originalName: "orphan.pdf",
      s3Key: "docs/orphan.pdf",
      mimeType: "application/pdf",
      createdAt: new Date("2025-01-16"),
    });

    const result = documentSerializer(doc);

    expect(result.url).toBe("");
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it("calls getDocumentUrl with the s3Key and volunteerId", async () => {
    const { getDocumentUrl } = await import("../../../server/utils");
    const doc = new Document({
      id: 4,
      volunteerId: 42,
      type: DocumentType.PASSPORT_ID,
      originalName: "id.jpg",
      s3Key: "docs/user-2/id.jpg",
      mimeType: "image/jpeg",
      createdAt: new Date(),
    });

    documentSerializer(doc);
    expect(getDocumentUrl).toHaveBeenCalledWith("docs/user-2/id.jpg", 42);
  });
});
