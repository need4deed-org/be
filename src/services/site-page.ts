import {
  ApiSitePageContent,
  ApiSitePageGet,
  ApiSitePagePut,
  ApiSitePageSaveError,
  Lang,
  SitePage,
} from "need4deed-sdk";
import { CDNBaseUrl, SitePageSaveError } from "../config";
import logger from "../logger";
import {
  CdnJsonFile,
  oneAtATime,
  readCdnJsonFile,
  versionOf,
  writeCdnJsonFile,
} from "./cdn-json-file";
import { getCdnStorage } from "./cdn-storage";

const LANGS = Object.values(Lang);

function fileOf(page: SitePage): CdnJsonFile {
  const storageKey = `site-pages/${page}.json`;
  return { storageKey, url: `${CDNBaseUrl}/${storageKey}` };
}

const isText = (value: unknown): value is string => typeof value === "string";

const hasTexts = (
  text: unknown,
  required: string[],
  optional: string[] = [],
): boolean =>
  typeof text === "object" &&
  text !== null &&
  LANGS.every((lang) => {
    const own = (text as Record<string, Record<string, unknown> | undefined>)[
      lang
    ];
    return (
      typeof own === "object" &&
      own !== null &&
      required.every((field) => isText(own[field])) &&
      optional.every((field) => own[field] === undefined || isText(own[field]))
    );
  });

function isSitePageContent(value: unknown): value is ApiSitePageContent {
  const content = value as ApiSitePageContent | null;
  return (
    typeof content === "object" &&
    content !== null &&
    hasTexts(content.page, ["title"], ["tagline", "intro"]) &&
    Array.isArray(content.sections) &&
    content.sections.every(
      (section) =>
        isText(section?.id) &&
        hasTexts(section.text, ["heading"], ["note"]) &&
        Array.isArray(section.items) &&
        section.items.every(
          (item) => isText(item?.id) && hasTexts(item.text, ["title", "body"]),
        ),
    )
  );
}

function parseContent(page: SitePage, raw: string): ApiSitePageContent | null {
  let content: unknown;
  try {
    content = JSON.parse(raw);
  } catch {
    content = null;
  }
  if (isSitePageContent(content)) {
    return content;
  }
  logger.warn(`site page "${page}": stored file has no usable content`);
  return null;
}

const isEditable = () => getCdnStorage() !== null;

function toGet(page: SitePage, raw: string | null): ApiSitePageGet {
  return {
    page,
    editable: isEditable(),
    version: versionOf(raw),
    content: raw === null ? null : parseContent(page, raw),
  };
}

export async function getSitePage(page: SitePage): Promise<ApiSitePageGet> {
  return toGet(page, await readCdnJsonFile(fileOf(page)));
}

type Problem = Omit<ApiSitePageSaveError, "message">;

function duplicateIdOf({ sections }: ApiSitePageContent): Problem | null {
  const sectionIds = new Set<string>();
  for (const section of sections) {
    if (sectionIds.has(section.id)) {
      return { code: "duplicate_id", sectionId: section.id };
    }
    sectionIds.add(section.id);
    const itemIds = new Set<string>();
    for (const item of section.items) {
      if (itemIds.has(item.id)) {
        return { code: "duplicate_id", sectionId: section.id, itemId: item.id };
      }
      itemIds.add(item.id);
    }
  }
  return null;
}

function blankTextOf({ page, sections }: ApiSitePageContent): Problem | null {
  for (const lang of LANGS) {
    if (!page[lang].title.trim()) {
      return { code: "blank_page_text", field: "title", lang };
    }
  }
  for (const { id: sectionId, text, items } of sections) {
    const lang = LANGS.find((l) => !text[l].heading.trim());
    if (lang) {
      return { code: "blank_heading", sectionId, field: "heading", lang };
    }
    if (items.length === 0) {
      return { code: "missing_items", sectionId };
    }
    for (const { id: itemId, text: itemText } of items) {
      for (const l of LANGS) {
        if (!itemText[l].title.trim()) {
          return {
            code: "blank_title",
            sectionId,
            itemId,
            field: "title",
            lang: l,
          };
        }
        if (!itemText[l].body.trim()) {
          return {
            code: "blank_body",
            sectionId,
            itemId,
            field: "body",
            lang: l,
          };
        }
      }
    }
  }
  return null;
}

const PROBLEM_MESSAGE: Record<Problem["code"], string> = {
  not_editable: "Page texts can't be saved in this environment.",
  version_conflict: "The page was changed in the meantime. Reload it first.",
  duplicate_id: "Every section and every item in a section needs its own id.",
  blank_page_text: "Fill in the page title.",
  blank_heading: "Fill in every section heading.",
  blank_title: "Fill in every item title.",
  blank_body: "Fill in every item text.",
  missing_items: "Every section needs at least one item.",
};

const fail = (problem: Problem): never => {
  throw new SitePageSaveError({
    ...problem,
    message: PROBLEM_MESSAGE[problem.code],
  });
};

async function save(
  page: SitePage,
  { version, content }: ApiSitePagePut,
  userId: number,
): Promise<ApiSitePageGet> {
  const storage = getCdnStorage();
  if (!storage) {
    return fail({ code: "not_editable" });
  }
  const file = fileOf(page);
  const currentRaw = await readCdnJsonFile(file);
  if (versionOf(currentRaw) !== version) {
    return fail({ code: "version_conflict" });
  }
  const problem = duplicateIdOf(content) ?? blankTextOf(content);
  if (problem) {
    return fail(problem);
  }

  const raw = `${JSON.stringify(content, null, 2)}\n`;
  await writeCdnJsonFile(storage, file.storageKey, currentRaw, raw);
  logger.info(`site page "${page}" saved by user ${userId}`);
  return toGet(page, raw);
}

export function saveSitePage(
  page: SitePage,
  put: ApiSitePagePut,
  userId: number,
): Promise<ApiSitePageGet> {
  return oneAtATime(`site-page:${page}`, () => save(page, put, userId));
}
