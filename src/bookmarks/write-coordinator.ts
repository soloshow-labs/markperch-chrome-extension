export function createWriteCoordinator() {
  let tail: Promise<unknown> = Promise.resolve();
  return function serializeWrite<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job);
    tail = result.catch(() => undefined);
    return result;
  };
}
export type WriteCoordinator = ReturnType<typeof createWriteCoordinator>;
