import { lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerHooks } from "./hooks-installer";

const HOOK = "/home/test/.claude-control/hooks/status-hook.sh";

describe("registerHooks", () => {
  let dir: string;
  let settingsPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cc-hooks-"));
    settingsPath = join(dir, "settings.json");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it("adds the hooks and keeps every other setting", async () => {
    await writeFile(settingsPath, JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, model: "opus" }));

    expect(await registerHooks(settingsPath, HOOK)).toBe(true);

    const written = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(written.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(written.model).toBe("opus");
    expect(written.hooks.Stop[0].hooks[0].command).toBe(HOOK);
    expect(written.hooks.PostToolUseFailure[0].matcher).toBe("Bash");
  });

  it("keeps a backup of the previous content", async () => {
    const original = '{\n  "model": "opus"\n}\n';
    await writeFile(settingsPath, original);

    await registerHooks(settingsPath, HOOK);

    expect(await readFile(`${settingsPath}.claude-control-backup`, "utf-8")).toBe(original);
  });

  it("does not touch invalid JSON, such as a half-written file", async () => {
    const partial = '{ "permissions": { "allow": [';
    await writeFile(settingsPath, partial);

    expect(await registerHooks(settingsPath, HOOK)).toBe(false);
    expect(await readFile(settingsPath, "utf-8")).toBe(partial);
  });

  it("does not touch a file whose JSON is not an object", async () => {
    await writeFile(settingsPath, "[]");

    expect(await registerHooks(settingsPath, HOOK)).toBe(false);
    expect(await readFile(settingsPath, "utf-8")).toBe("[]");
  });

  it("does not create a missing settings file", async () => {
    expect(await registerHooks(settingsPath, HOOK)).toBe(false);
    await expect(stat(settingsPath)).rejects.toThrow();
  });

  it("does not rewrite the file when the hooks are already there", async () => {
    await writeFile(settingsPath, "{}");
    await registerHooks(settingsPath, HOOK);
    const afterFirst = await readFile(settingsPath, "utf-8");
    await rm(`${settingsPath}.claude-control-backup`);

    expect(await registerHooks(settingsPath, HOOK)).toBe(true);

    expect(await readFile(settingsPath, "utf-8")).toBe(afterFirst);
    await expect(stat(`${settingsPath}.claude-control-backup`)).rejects.toThrow();
  });

  it("writes through a symlinked settings file and keeps the link", async () => {
    const target = join(dir, "dotfiles-settings.json");
    await writeFile(target, '{"model":"opus"}');
    await symlink(target, settingsPath);

    expect(await registerHooks(settingsPath, HOOK)).toBe(true);

    expect((await lstat(settingsPath)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, "utf-8")).hooks.Stop[0].hooks[0].command).toBe(HOOK);
  });

  it("keeps the file mode", async () => {
    await writeFile(settingsPath, "{}", { mode: 0o600 });

    await registerHooks(settingsPath, HOOK);

    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600);
  });
});
