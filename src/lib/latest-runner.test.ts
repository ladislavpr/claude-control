import { describe, expect, it } from "vitest";
import { createLatestRunner } from "./latest-runner";

/** A task whose runs finish only when the test resolves them. */
function controllableTask() {
  const started: number[] = [];
  const finishers: (() => void)[] = [];
  const task = (value: number) =>
    new Promise<void>((resolve) => {
      started.push(value);
      finishers.push(resolve);
    });
  const finishNext = async () => {
    finishers.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { task, started, finishNext };
}

describe("createLatestRunner", () => {
  it("runs one value at a time and, after the current run, only the latest value given meanwhile", async () => {
    const { task, started, finishNext } = controllableTask();
    const run = createLatestRunner(task);

    run(1);
    run(2);
    run(3);
    expect(started).toEqual([1]);

    await finishNext();
    expect(started).toEqual([1, 3]);

    await finishNext();
    expect(started).toEqual([1, 3]);
  });

  it("keeps going after a run fails", async () => {
    const started: number[] = [];
    const run = createLatestRunner(async (value: number) => {
      started.push(value);
      if (value === 1) throw new Error("boom");
    });

    run(1);
    await new Promise((r) => setTimeout(r, 0));
    run(2);
    await new Promise((r) => setTimeout(r, 0));

    expect(started).toEqual([1, 2]);
  });
});
