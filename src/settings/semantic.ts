import type { RecommendationSettings } from "../recommendation/types";

/** Change the recommendation preference without changing credentials or index data. */
export async function saveSemanticEnabled(
  port: {
    read: () => Promise<RecommendationSettings>;
    write: (settings: RecommendationSettings) => Promise<void>;
    invalidate: () => void;
  },
  enabled: boolean,
  options?: Partial<
    Pick<
      RecommendationSettings,
      "portraitFreshness" | "semanticSkipFolderLimit" | "semanticTimeoutMs"
    >
  >,
) {
  const previous = await port.read();
  await port.write({
    ...previous,
    semanticEnabled: enabled,
    ...(options?.portraitFreshness !== undefined
      ? { portraitFreshness: options.portraitFreshness }
      : {}),
    ...(options?.semanticSkipFolderLimit !== undefined
      ? { semanticSkipFolderLimit: options.semanticSkipFolderLimit }
      : {}),
    ...(options?.semanticTimeoutMs !== undefined
      ? { semanticTimeoutMs: options.semanticTimeoutMs }
      : {}),
    revision: previous.revision + 1,
  });
  port.invalidate();
}
