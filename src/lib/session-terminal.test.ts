import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcessTreeEntry } from "./terminal/types";

/** What `ps -t <tty> -o pid=,ppid=` prints. */
let psOutput = "";
const closeSession = vi.fn();
vi.mock("child_process", () => ({
  execFile: (_bin: string, _args: string[], _opts: unknown, cb: (e: null, r: { stdout: string }) => void) =>
    cb(null, { stdout: psOutput }),
}));
vi.mock("./terminal", () => ({ closeSession }));

const { ancestorsOnTty, closeSessionTerminal, mayCloseTerminal } = await import("./session-terminal");

const tree = (entries: [pid: number, ppid: number][]) =>
  new Map<number, ProcessTreeEntry>(entries.map(([pid, ppid]) => [pid, { ppid, comm: "x", cpuPercent: 0 }]));

// An iTerm tab: iTermServer 920 (no tty) → login 939 → zsh 969 → claude 1000.
const ITERM = tree([
  [920, 1],
  [939, 920],
  [969, 939],
  [1000, 969],
]);

describe("ancestorsOnTty", () => {
  it("climbs from claude while its ancestors are on its tty, nearest first", () => {
    expect(ancestorsOnTty(1000, ITERM, new Set([939, 969, 1000]))).toEqual([969, 939]);
  });

  it("has none for a claude the tab runs directly", () => {
    expect(ancestorsOnTty(1000, ITERM, new Set([1000]))).toEqual([]);
  });
});

describe("mayCloseTerminal", () => {
  const ancestors = [969, 939];

  it("closes a tab where only claude's shell is left, whatever left the shell", () => {
    // A prompt's helper daemon, re-parented to launchd, and an MCP server claude left behind.
    const left = new Map([
      [939, 920],
      [969, 939],
      [11216, 1],
      [11222, 11216],
      [66986, 1],
    ]);
    expect(mayCloseTerminal(left, ancestors)).toBe(true);
  });

  it("keeps a tab where the shell runs another job: a suspended claude, a dev server", () => {
    const left = new Map([
      [939, 920],
      [969, 939],
      [2000, 969],
    ]);
    expect(mayCloseTerminal(left, ancestors)).toBe(false);
  });

  it("keeps a tab once its shell is gone: the tty may be a new tab's", () => {
    expect(mayCloseTerminal(new Map([[3000, 2990]]), ancestors)).toBe(false);
    expect(mayCloseTerminal(new Map(), ancestors)).toBe(false);
    expect(mayCloseTerminal(new Map([[3000, 2990]]), [])).toBe(false);
  });

  it("keeps a tab when ps could not tell what runs there", () => {
    expect(mayCloseTerminal(null, ancestors)).toBe(false);
  });

  it("counts a wrapper that ended with claude (caffeinate) as gone, not as another job", () => {
    const left = new Map([
      [939, 920],
      [969, 939],
    ]);
    expect(mayCloseTerminal(left, [980, 969, 939])).toBe(true);
  });
});

describe("closeSessionTerminal", () => {
  const terminal = {
    info: { app: "kitty", appName: "kitty", processName: "kitty", pid: 1000, inTmux: false, tty: "/dev/ttys007" },
    ancestors: [980, 969, 939],
  } as const;

  beforeEach(() => {
    closeSession.mockReset().mockResolvedValue(true);
  });

  it("closes it by the nearest ancestor still there: kitty finds the window by a process in it", async () => {
    psOutput = "  939   920\n  969   939\n";

    expect(await closeSessionTerminal({ ...terminal, ancestors: [...terminal.ancestors] })).toBe(true);
    expect(closeSession).toHaveBeenCalledWith({ ...terminal.info, pid: 969 });
  });

  it("leaves it open while the shell runs another job", async () => {
    psOutput = "  939   920\n  969   939\n 2000   969\n";

    expect(await closeSessionTerminal({ ...terminal, ancestors: [...terminal.ancestors] })).toBe(false);
    expect(closeSession).not.toHaveBeenCalled();
  });
});
