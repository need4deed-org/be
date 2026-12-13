import { ApiSearchSuggestion, SearchSuggestionCategory } from "need4deed-sdk";

export type SearchSuggestionRow = {
  category: SearchSuggestionCategory;
  filter_key: string | null;
  id: number;
  label: string;
};

export function dtoSearchSuggestion({
  category,
  filter_key: filterKey,
  id,
  label,
}: SearchSuggestionRow): ApiSearchSuggestion {
  return {
    category,
    label,
    id,
    ...(filterKey ? { filterKey, filterValue: String(id) } : {}),
  };
}
