export interface FrameBatcher<T> {
  /** Queues `value` under `key`, replacing any queued value for it, and schedules one flush. */
  push(key: string, value: T): void;
  /** Drops the queued value for `key`, if any. */
  drop(key: string): void;
  /** Applies everything queued now. */
  flush(): void;
}

/**
 * Coalesces frequent updates (such as per-token interim text) into one `apply` per animation
 * frame, keeping the latest value per key.
 */
export function createFrameBatcher<T>(
  apply: (values: Map<string, T>) => void,
  schedule: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb),
): FrameBatcher<T> {
  let queued = new Map<string, T>();
  let scheduled = false;
  const batcher: FrameBatcher<T> = {
    push(key, value) {
      queued.set(key, value);
      if (scheduled) return;
      scheduled = true;
      schedule(() => {
        scheduled = false;
        batcher.flush();
      });
    },
    drop(key) {
      queued.delete(key);
    },
    flush() {
      if (queued.size === 0) return;
      const values = queued;
      queued = new Map();
      apply(values);
    },
  };
  return batcher;
}
