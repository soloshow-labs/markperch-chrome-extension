import { modelRevision, type ModelConfig } from "../providers/config";
import type { FolderVector } from "./types";

/** Hash the exact embedding input and its provider/privacy boundary, never credentials. */
export async function vectorSourceHash(
  text: string,
  config: ModelConfig,
  exclusions: string[],
) {
  const data = JSON.stringify([
    "embedding-input-v1",
    config.provider,
    config.endpoint,
    config.model,
    modelRevision(config),
    [...exclusions].sort(),
    text,
  ]);
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Normalize a finite non-zero vector to unit L2 length; returns null if invalid or zero. */
export function normalizeVector(values: Float32Array): Float32Array | null {
  const len = values.length;
  if (len === 0) return null;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) return null;
    sumSq += v * v;
  }
  if (!(sumSq > 0)) return null;
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) return null;
  const unit = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    unit[i] = values[i]! / norm;
  }
  return unit;
}

export function reusableVector(row: FolderVector, sourceHash: string) {
  if (row.sourceHash !== sourceHash || row.values.length === 0) return false;
  let hasNonZero = false;
  for (let i = 0; i < row.values.length; i++) {
    const v = row.values[i]!;
    if (!Number.isFinite(v)) return false;
    if (v !== 0) hasNonZero = true;
  }
  return hasNonZero;
}
