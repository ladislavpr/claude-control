/**
 * Runs `task` one call at a time, for the latest value only: a value that arrives while a run is
 * in flight replaces any value already waiting, and runs once the current run settles. So the
 * last value given is always the last one run, even when an earlier run is slower.
 */
export function createLatestRunner<T>(task: (value: T) => Promise<void>): (value: T) => void {
  let waiting: { value: T } | null = null;
  let running = false;

  async function pump(): Promise<void> {
    if (running || waiting === null) return;
    const { value } = waiting;
    waiting = null;
    running = true;
    try {
      await task(value);
    } catch (err) {
      console.error(err);
    } finally {
      running = false;
      void pump();
    }
  }

  return (value: T) => {
    waiting = { value };
    void pump();
  };
}
