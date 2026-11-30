import { EntityTableName, Lang } from "need4deed-sdk";
import { getOptions } from "./for-routes";

export type OptionTitles = (
  list: EntityTableName,
  item: { id: number; title?: string },
) => string;

export async function loadOptionTitles(lang: Lang): Promise<OptionTitles> {
  const options = await getOptions(undefined, lang);
  const byList = new Map(
    Object.entries(options).map(([list, items]) => [
      list,
      new Map((items ?? []).map(({ id, title }) => [Number(id), title])),
    ]),
  );
  return (list, { id, title }) => byList.get(list)?.get(id) ?? title ?? "";
}
