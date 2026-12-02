import type { SaveIntent } from "../contracts/domain";

export type FeedbackKind =
  "manual" | "corrected" | "accepted" | "retained" | "unknown";

/** Describes observed interaction, not a ground-truth correctness label. */
export function feedbackKind(intent: SaveIntent): FeedbackKind {
  const feedback = intent.feedback;
  if (!feedback || feedback.version !== 1) return "unknown";
  if (feedback.selection === "existing") return "retained";
  if (feedback.selection === "automatic")
    return feedback.recommendation?.best === intent.folderId
      ? "accepted"
      : "unknown";
  if (feedback.selection !== "manual") return "unknown";
  if (!feedback.recommendation) return "manual";
  return feedback.recommendation.best === intent.folderId
    ? "accepted"
    : "corrected";
}

export function isLearningFeedback(kind: FeedbackKind) {
  return kind === "manual" || kind === "corrected";
}
