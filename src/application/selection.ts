import type { Selection, Recommendation } from "../contracts/domain";
export function applyRecommendation(
  selection: Selection,
  result: Recommendation,
): Selection {
  if (selection.origin === "manual") return selection;
  if (
    (result.status === "complete" || result.status === "basic") &&
    result.best
  )
    return { origin: "ai", folderId: result.best };
  return selection;
}
export function shouldSubmit(
  event: { key: string; isComposing: boolean; repeat: boolean },
  composing: boolean,
  searchFocused: boolean,
) {
  return (
    event.key === "Enter" &&
    !event.isComposing &&
    !event.repeat &&
    !composing &&
    !searchFocused
  );
}
