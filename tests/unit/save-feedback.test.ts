import { expect, it } from "vitest";
import type { SaveFeedback, SaveIntent } from "../../src/contracts/domain";
import { parseRequest } from "../../src/contracts/messages";
import {
  feedbackKind,
  isLearningFeedback,
} from "../../src/recommendation/save-feedback";

const intent: SaveIntent = {
  operationId: "o",
  page: {
    kind: "metadata",
    tabId: 1,
    revision: 1,
    url: "https://example.test/",
  },
  folderId: "chosen",
  title: "Title",
  url: "https://example.test/",
  target: { kind: "create" },
};
const shown = {
  best: "suggested",
  alternatives: ["chosen"],
  preferenceApplied: false,
};
it.each<[SaveFeedback | undefined, string, boolean]>([
  [undefined, "unknown", false],
  [{ version: 1, selection: "manual" }, "manual", true],
  [
    { version: 1, selection: "manual", recommendation: shown },
    "corrected",
    true,
  ],
  [
    {
      version: 1,
      selection: "manual",
      recommendation: { ...shown, best: "chosen" },
    },
    "accepted",
    false,
  ],
  [
    {
      version: 1,
      selection: "automatic",
      recommendation: { ...shown, best: "chosen", preferenceApplied: true },
    },
    "accepted",
    false,
  ],
  [
    { version: 1, selection: "automatic", recommendation: shown },
    "unknown",
    false,
  ],
  [{ version: 1, selection: "automatic" }, "unknown", false],
  [
    { version: 1, selection: "existing", recommendation: shown },
    "retained",
    false,
  ],
])(
  "classifies %j without inventing correctness labels",
  (feedback, expected, learn) => {
    const kind = feedbackKind({ ...intent, feedback });
    expect(kind).toBe(expected);
    expect(isLearningFeedback(kind)).toBe(learn);
  },
);

it("requires bounded feedback on save requests", () => {
  const input = { ...intent, sessionId: "s" };
  expect(parseRequest({ type: "save", input })).toBeNull();
  const feedback = { version: 1, selection: "manual", recommendation: shown };
  expect(
    parseRequest({ type: "save", input: { ...input, feedback } }),
  ).not.toBeNull();
  for (const invalid of [
    { ...feedback, version: 2 },
    { ...feedback, selection: "correct" },
    {
      ...feedback,
      recommendation: { ...shown, alternatives: ["a", "b", "c", "d"] },
    },
    { ...feedback, pageText: "unbounded content" },
  ])
    expect(
      parseRequest({ type: "save", input: { ...input, feedback: invalid } }),
    ).toBeNull();
});
