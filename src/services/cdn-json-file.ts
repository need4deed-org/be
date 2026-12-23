import { createHash } from "node:crypto";
import { CdnUnavailableError, emailTemplateFetchTimeoutMs } from "../config";
import logger from "../logger";
import { CdnStorage, getCdnStorage } from "./cdn-storage";

export interface CdnJsonFile {
  storageKey: string;
  url: string;
}

async function readFromCdn(url: string): Promise<string | null> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(emailTemplateFetchTimeoutMs),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new CdnUnavailableError(
      `The CDN answered ${response.status} for this file.`,
    );
  }
  return response.text();
}

export async function readCdnJsonFile({
  storageKey,
  url,
}: CdnJsonFile): Promise<string | null> {
  const storage = getCdnStorage();
  try {
    return storage ? await storage.read(storageKey) : await readFromCdn(url);
  } catch (err) {
    if (err instanceof CdnUnavailableError) {
      throw err;
    }
    logger.warn(
      `"${storageKey}" read failed: ${err instanceof Error ? err.message : err}`,
    );
    throw new CdnUnavailableError();
  }
}

export function versionOf(raw: string | null): string {
  return createHash("sha256")
    .update(raw ?? "")
    .digest("hex");
}

const pendingSaves = new Map<string, Promise<unknown>>();

export function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (pendingSaves.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(task);
  pendingSaves.set(key, run);
  return run;
}

function historyKeyOf(storageKey: string, at: Date): string {
  const slash = storageKey.lastIndexOf("/");
  const name = storageKey.slice(slash + 1).replace(/\.json$/, "");
  return `${storageKey.slice(0, slash + 1)}_history/${name}/${at.toISOString().replace(/[:.]/g, "-")}.json`;
}

export async function writeCdnJsonFile(
  storage: CdnStorage,
  storageKey: string,
  currentRaw: string | null,
  raw: string,
): Promise<void> {
  if (currentRaw !== null) {
    await storage.write(
      historyKeyOf(storageKey, new Date()),
      currentRaw,
      "application/json",
    );
  }
  await storage.write(storageKey, raw, "application/json");
}
