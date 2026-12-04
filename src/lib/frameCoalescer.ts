/** Calls `callback` once at the next frame boundary; the returned function withdraws it. */
export type FrameScheduler = (callback: () => void) => () => void;

export interface FrameCoalescer<T> {
  /**
   * Asks for a run. The first request of a frame runs at once; later ones in the same
   * frame are folded into a single run at the start of the next frame, with the argument
   * of the latest request.
   */
  request(arg: T): void;
  /** Runs a folded request now instead of at the next frame. */
  flush(): void;
  /** Drops a folded request and forgets the current frame. */
  cancel(): void;
}

/**
 * Limits `run` to once per frame without losing a trigger: whatever the last request saw
 * is always followed by a run.
 */
export function createFrameCoalescer<T>(
  run: (arg: T) => void,
  schedule: FrameScheduler
): FrameCoalescer<T> {
  // True from a run until the next frame boundary that finds nothing waiting.
  let ranThisFrame = false;
  let waiting: { arg: T } | null = null;
  let withdraw: (() => void) | null = null;

  const onFrame = () => {
    withdraw = null;
    if (!waiting) {
      ranThisFrame = false;
      return;
    }
    const { arg } = waiting;
    waiting = null;
    // This run belongs to the frame that just began; watch for the one after it.
    withdraw = schedule(onFrame);
    run(arg);
  };

  return {
    request(arg) {
      if (ranThisFrame) {
        waiting = { arg };
        return;
      }
      ranThisFrame = true;
      withdraw = schedule(onFrame);
      run(arg);
    },
    flush() {
      if (!waiting) return;
      const { arg } = waiting;
      waiting = null;
      run(arg);
    },
    cancel() {
      withdraw?.();
      withdraw = null;
      waiting = null;
      ranThisFrame = false;
    },
  };
}

/**
 * A frame boundary is the next animation frame. A hidden window gets no animation frames,
 * so a timer stands in after `fallbackMs`; whichever comes first fires, once.
 */
export function frameOrTimeout(
  host: {
    requestAnimationFrame(callback: () => void): number;
    cancelAnimationFrame(handle: number): void;
    setTimeout(callback: () => void, ms: number): number;
    clearTimeout(handle: number): void;
  },
  fallbackMs: number
): FrameScheduler {
  return (callback) => {
    let settled = false;
    let frame: number | undefined;
    let timer: number | undefined;
    const withdraw = () => {
      settled = true;
      if (frame !== undefined) host.cancelAnimationFrame(frame);
      if (timer !== undefined) host.clearTimeout(timer);
    };
    const fire = () => {
      if (settled) return;
      withdraw();
      callback();
    };
    frame = host.requestAnimationFrame(fire);
    timer = host.setTimeout(fire, fallbackMs);
    return withdraw;
  };
}
