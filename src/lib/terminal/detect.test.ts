import { describe, expect, it, vi } from "vitest";
import { findClaudePidsFromTree, findHostApp, findTerminalInTree, isOrphaned, matchTerminal } from "./detect";
import type { ProcessTreeEntry } from "./types";

describe("matchTerminal", () => {
  it("matches iTerm2 by basename", () => {
    expect(matchTerminal("iTerm2")).toEqual({
      app: "iterm",
      appName: "iTerm2",
      processName: "iTerm2",
    });
  });

  it("matches from full macOS path", () => {
    expect(matchTerminal("/Applications/iTerm.app/Contents/MacOS/iTerm2")).toEqual({
      app: "iterm",
      appName: "iTerm2",
      processName: "iTerm2",
    });
  });

  it("matches Terminal (case-insensitive)", () => {
    expect(matchTerminal("Terminal")).toEqual({
      app: "terminal-app",
      appName: "Terminal",
      processName: "Terminal",
    });
  });

  it("matches ghostty", () => {
    expect(matchTerminal("ghostty")).toEqual({
      app: "ghostty",
      appName: "Ghostty",
      processName: "ghostty",
    });
  });

  it("matches wezterm-gui", () => {
    expect(matchTerminal("wezterm-gui")).toEqual({
      app: "wezterm",
      appName: "WezTerm",
      processName: "wezterm-gui",
    });
  });

  it("matches kitty", () => {
    expect(matchTerminal("kitty")?.app).toBe("kitty");
  });

  it("matches alacritty", () => {
    expect(matchTerminal("alacritty")?.app).toBe("alacritty");
  });

  it("matches cmux", () => {
    expect(matchTerminal("cmux")).toEqual({
      app: "cmux",
      appName: "Cmux",
      processName: "cmux",
    });
  });

  it("returns null for unknown process", () => {
    expect(matchTerminal("sshd")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(matchTerminal("")).toBeNull();
  });
});

describe("findTerminalInTree", () => {
  it("walks up to find iTerm2", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 30, comm: "zsh", cpuPercent: 0 }],
      [30, { ppid: 10, comm: "login", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "iTerm2", cpuPercent: 0 }],
    ]);
    const result = findTerminalInTree(100, tree);
    expect(result.app).toBe("iterm");
    expect(result.appName).toBe("iTerm2");
  });

  it("walks up to find Terminal.app", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [200, { ppid: 150, comm: "claude", cpuPercent: 0 }],
      [150, { ppid: 120, comm: "bash", cpuPercent: 0 }],
      [120, { ppid: 1, comm: "Terminal", cpuPercent: 0 }],
    ]);
    const result = findTerminalInTree(200, tree);
    expect(result.app).toBe("terminal-app");
  });

  it("returns unknown when no terminal ancestor found", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 30, comm: "zsh", cpuPercent: 0 }],
      [30, { ppid: 10, comm: "login", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "sshd", cpuPercent: 0 }],
    ]);
    const result = findTerminalInTree(100, tree);
    expect(result.app).toBe("unknown");
  });

  it("handles cycle protection (pid points to itself)", () => {
    const tree = new Map<number, ProcessTreeEntry>([[100, { ppid: 100, comm: "claude", cpuPercent: 0 }]]);
    const result = findTerminalInTree(100, tree);
    expect(result.app).toBe("unknown");
  });

  it("returns unknown for empty tree", () => {
    const result = findTerminalInTree(100, new Map());
    expect(result.app).toBe("unknown");
  });

  it("handles full path comm entries", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 10, comm: "/bin/zsh", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "/Applications/Ghostty.app/Contents/MacOS/ghostty", cpuPercent: 0 }],
    ]);
    const result = findTerminalInTree(100, tree);
    expect(result.app).toBe("ghostty");
  });

  it("stops at PID 1 without matching", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 1, comm: "zsh", cpuPercent: 0 }],
      [1, { ppid: 0, comm: "launchd", cpuPercent: 0 }],
    ]);
    const result = findTerminalInTree(100, tree);
    expect(result.app).toBe("unknown");
  });
});

describe("findClaudePidsFromTree", () => {
  it("extracts claude PIDs", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 10, comm: "zsh", cpuPercent: 0 }],
      [200, { ppid: 150, comm: "claude", cpuPercent: 0 }],
      [150, { ppid: 10, comm: "bash", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "iTerm2", cpuPercent: 0 }],
    ]);
    const pids = findClaudePidsFromTree(tree);
    expect(pids).toContain(100);
    expect(pids).toContain(200);
    expect(pids).toHaveLength(2);
  });

  it("returns empty array when no claude processes", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [50, { ppid: 10, comm: "zsh", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "iTerm2", cpuPercent: 0 }],
    ]);
    expect(findClaudePidsFromTree(tree)).toHaveLength(0);
  });

  it("matches claude with full path (e.g. cmux terminals)", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "/Users/someone/.local/bin/claude", cpuPercent: 0 }],
      [50, { ppid: 10, comm: "zsh", cpuPercent: 0 }],
    ]);
    const pids = findClaudePidsFromTree(tree);
    expect(pids).toContain(100);
    expect(pids).toHaveLength(1);
  });

  it("does not match partial names like claude-code", () => {
    const tree = new Map<number, ProcessTreeEntry>([[100, { ppid: 50, comm: "claude-code", cpuPercent: 0 }]]);
    expect(findClaudePidsFromTree(tree)).toHaveLength(0);
  });
});

describe("isOrphaned", () => {
  it("returns false when a known terminal is in the ancestor chain", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 300, cpuPercent: 0, comm: "zsh" }],
      [300, { ppid: 1, cpuPercent: 1, comm: "iTerm2" }],
    ]);
    expect(isOrphaned(100, tree, false)).toBe(false);
  });

  it("returns true when no known terminal is in the ancestor chain", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 1, cpuPercent: 0, comm: "zsh" }],
    ]);
    expect(isOrphaned(100, tree, false)).toBe(true);
  });

  it("returns false when session is in tmux with attached client", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 1, cpuPercent: 0, comm: "zsh" }],
    ]);
    expect(isOrphaned(100, tree, true, true)).toBe(false);
  });

  it("returns true when session is in tmux but detached (no client)", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 1, cpuPercent: 0, comm: "zsh" }],
    ]);
    expect(isOrphaned(100, tree, true, false)).toBe(true);
  });

  it("returns false when pid is not in the tree", () => {
    const tree = new Map<number, ProcessTreeEntry>();
    expect(isOrphaned(999, tree, false)).toBe(false);
  });

  it("returns false when sshd is in the ancestor chain (SSH session)", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 300, cpuPercent: 0, comm: "bash" }],
      [300, { ppid: 1, cpuPercent: 0, comm: "sshd" }],
    ]);
    expect(isOrphaned(100, tree, false)).toBe(false);
  });

  it("returns false for a session inside an app, such as VS Code's Claude Code extension", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [
        200,
        {
          ppid: 1,
          cpuPercent: 0,
          comm: "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)",
        },
      ],
    ]);
    expect(isOrphaned(100, tree, false)).toBe(false);
  });

  it("returns true when ancestor chain ends at launchd (PID 1) with no terminal", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 200, cpuPercent: 5, comm: "claude" }],
      [200, { ppid: 1, cpuPercent: 0, comm: "zsh" }],
      [1, { ppid: 0, cpuPercent: 0, comm: "launchd" }],
    ]);
    expect(isOrphaned(100, tree, false)).toBe(true);
  });
});

describe("detectTerminal cache", () => {
  const CLAUDE = 100;
  const pane = {
    tty: "/dev/ttys005",
    paneId: "%5",
    sessionName: "main",
    windowIndex: 1,
    paneIndex: 0,
    target: "main:1.0",
  };
  const panes = new Map([[pane.tty, pane]]);
  /** iTerm (pid 400) hosts the tmux clients; the claude process runs under the tmux server. */
  const treeWithClient = (clientPid: number) =>
    new Map<number, ProcessTreeEntry>([
      [CLAUDE, { ppid: 300, comm: "claude", cpuPercent: 0 }],
      [300, { ppid: 1, comm: "tmux", cpuPercent: 0 }],
      [400, { ppid: 1, comm: "/Applications/iTerm.app/Contents/MacOS/iTerm2", cpuPercent: 0 }],
      [clientPid, { ppid: 400, comm: "tmux", cpuPercent: 0 }],
    ]);

  async function loadDetect(clients: () => string) {
    vi.resetModules();
    const execMock = vi.fn().mockImplementation((...args: unknown[]) => {
      const cb = args[args.length - 1] as (err: null, result: { stdout: string; stderr: string }) => void;
      const stdout = args[0] === "ps" ? "ttys005\n" : clients();
      cb(null, { stdout, stderr: "" });
    });
    vi.doMock("child_process", () => ({ execFile: execMock }));
    return { ...(await import("./detect")), execMock };
  }

  it("reuses the cached terminal while the session's tmux client runs", async () => {
    const { detectTerminal, execMock } = await loadDetect(() => "/dev/ttys003\t500\tmain\n");

    const first = await detectTerminal(CLAUDE, treeWithClient(500), panes);
    const calls = execMock.mock.calls.length;
    const second = await detectTerminal(CLAUDE, treeWithClient(500), panes);

    expect(first).toMatchObject({ app: "iterm", tmux: { clientPid: 500, clientTty: "/dev/ttys003" } });
    expect(second).toBe(first);
    expect(execMock.mock.calls.length).toBe(calls);
  });

  it("detects again once the cached tmux client has exited (reattached from another tab)", async () => {
    let clients = "/dev/ttys003\t500\tmain\n";
    const { detectTerminal } = await loadDetect(() => clients);
    await detectTerminal(CLAUDE, treeWithClient(500), panes);

    clients = "/dev/ttys009\t600\tmain\n";
    const after = await detectTerminal(CLAUDE, treeWithClient(600), panes);

    expect(after.tmux).toMatchObject({ clientPid: 600, clientTty: "/dev/ttys009" });
  });
});

describe("findHostApp", () => {
  const VSCODE = "/Applications/Visual Studio Code.app";
  /** VS Code's Claude Code extension: claude under the extension host, a helper inside VS Code's bundle. */
  const extensionTree = new Map<number, ProcessTreeEntry>([
    [
      100,
      {
        ppid: 50,
        comm: "/Users/me/.vscode/extensions/anthropic.claude-code-2.1.0-darwin-arm64/resources/native-binary/claude",
        cpuPercent: 0,
      },
    ],
    [
      50,
      {
        ppid: 10,
        comm: `${VSCODE}/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)`,
        cpuPercent: 0,
      },
    ],
    [10, { ppid: 1, comm: `${VSCODE}/Contents/MacOS/Code`, cpuPercent: 0 }],
  ]);

  it("finds the app a session runs in, taking a helper as its outer app", () => {
    expect(findHostApp(100, extensionTree)).toBe(VSCODE);
  });

  it("is null for a session outside any app bundle", () => {
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 50, comm: "claude", cpuPercent: 0 }],
      [50, { ppid: 1, comm: "/usr/sbin/sshd", cpuPercent: 0 }],
    ]);
    expect(findHostApp(100, tree)).toBeNull();
  });
});

describe("detectTerminal without a terminal", () => {
  it("remembers the app a session without a tty runs in", async () => {
    vi.resetModules();
    vi.doMock("child_process", () => ({
      execFile: (...args: unknown[]) => {
        const cb = args[args.length - 1] as (err: null, result: { stdout: string; stderr: string }) => void;
        cb(null, { stdout: "??\n", stderr: "" });
      },
    }));
    const { detectTerminal } = await import("./detect");
    const tree = new Map<number, ProcessTreeEntry>([
      [100, { ppid: 10, comm: "claude", cpuPercent: 0 }],
      [10, { ppid: 1, comm: "/Applications/Visual Studio Code.app/Contents/MacOS/Code", cpuPercent: 0 }],
    ]);

    expect(await detectTerminal(100, tree, new Map())).toMatchObject({
      app: "unknown",
      tty: "",
      hostApp: "/Applications/Visual Studio Code.app",
    });
  });
});
