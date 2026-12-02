import { ServiceError } from "../providers/config";
export type Candidate = { id: string; description: string };
export const NONE = "none";
export type GroupOptions = {
  maximumChoices: number;
  noneSlots: number;
  contextBudget: number;
  stateCost: number;
  estimate: (text: string) => number;
};
// UTF-8 bytes are a deliberately conservative context estimate, not measured tokens.
export const estimate = (text: string) =>
  new TextEncoder().encode(JSON.stringify(text)).byteLength;
export function groupFolders<T extends Candidate>(
  items: T[],
  options: GroupOptions,
): T[][] {
  const limit = Math.min(255, options.maximumChoices) - options.noneSlots;
  if (limit < 1 || options.contextBudget <= options.stateCost + 512)
    throw new ServiceError("configuration");
  const groups: T[][] = [];
  let group: T[] = [],
    cost = options.stateCost + 512;
  for (const item of items) {
    const size = options.estimate(item.description) + 64;
    if (size + options.stateCost + 512 > options.contextBudget)
      throw new ServiceError("context-budget");
    if (group.length >= limit || cost + size > options.contextBudget) {
      groups.push(group);
      group = [];
      cost = options.stateCost + 512;
    }
    group.push(item);
    cost += size;
  }
  if (group.length) groups.push(group);
  return groups;
}
export function choiceMap(items: Candidate[]) {
  return Object.fromEntries([
    [NONE, "None of these folders appropriately fits this page."],
    ...items.map((c, i) => [`f${i}`, c.description]),
  ]);
}
export async function concurrentMap<T, R>(
  items: T[],
  workers: number,
  signal: AbortSignal,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0,
    failure: unknown;
  await Promise.all(
    Array.from({ length: Math.min(workers, items.length) }, async () => {
      while (!failure && cursor < items.length) {
        if (signal.aborted) {
          failure = new ServiceError("cancelled");
          break;
        }
        const index = cursor++;
        try {
          results[index] = await run(items[index]!);
        } catch (error) {
          failure = error;
        }
      }
    }),
  );
  if (failure) throw failure;
  return results;
}
