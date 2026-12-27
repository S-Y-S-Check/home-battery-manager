/**
 * 0.6.9: a call to Homey that never answers must not stop the job that waits
 * for it (the recorder's minute, the plan run). The call itself cannot be
 * cancelled; its answer is dropped.
 */
export function withTimeLimit<T>(
  call: () => Promise<T>,
  ms: number,
  what: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what}: no answer within ${ms / 1000} s`)),
      ms
    );
    const done = (): void => clearTimeout(timer);
    // `call` itself may throw, or give no promise.
    void (async () => call())().then(
      value => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error as Error);
      }
    );
  });
}
