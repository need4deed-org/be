import { Lang } from "need4deed-sdk";
import { OptionTitles } from "../../../services/dto/dto-csv-export";
import { getOptions } from "./for-routes";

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
