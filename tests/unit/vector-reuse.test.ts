import { it, expect } from "vitest";
import {
  reusableVector,
  vectorSourceHash,
} from "../../src/indexing/vector-reuse";
import { defaults } from "../../src/providers/config";

it("keys reuse by exact text, configuration and privacy boundaries", async () => {
  const config = { ...defaults("embedding"), model: "fixture", revision: 1 };
  const original = await vectorSourceHash("用途：测试", config, [
    "https://b.test",
    "https://a.test",
  ]);
  expect(
    await vectorSourceHash("用途：测试", config, [
      "https://a.test",
      "https://b.test",
    ]),
  ).toBe(original);
  for (const changed of [
    { ...config, model: "new" },
    { ...config, endpoint: "https://other.test" },
    { ...config, revision: 2 },
  ])
    expect(
      await vectorSourceHash("用途：测试", changed, [
        "https://a.test",
        "https://b.test",
      ]),
    ).not.toBe(original);
  expect(
    await vectorSourceHash("用途：不同", config, [
      "https://a.test",
      "https://b.test",
    ]),
  ).not.toBe(original);
  expect(await vectorSourceHash("用途：测试", config, [])).not.toBe(original);
});

it("does not reuse unsigned, mismatched, zero or nonfinite cached vectors", () => {
  const row = {
    id: "a",
    generation: "g",
    folderId: "a",
    sourceHash: "signature",
    values: new Float32Array([1, 0.5]),
  };
  expect(reusableVector(row, "signature")).toBe(true);
  expect(reusableVector(row, "other")).toBe(false);
  expect(reusableVector({ ...row, sourceHash: undefined }, "signature")).toBe(
    false,
  );
  for (const values of [[], [0, 0], [1, NaN], [1, Infinity]])
    expect(
      reusableVector({ ...row, values: new Float32Array(values) }, "signature"),
    ).toBe(false);
});
