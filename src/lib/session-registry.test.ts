import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyRegistryStatus, readSessionRegistry } from "./session-registry";

describe("classifyRegistryStatus", () => {
  it("maps the registry statuses", () => {
    expect(classifyRegistryStatus("busy")).toBe("working");
    expect(classifyRegistryStatus("idle")).toBe("idle");
    expect(classifyRegistryStatus("waiting")).toBe("waiting");
  });

  it("returns null for unknown or missing values so the heuristics take over", () => {
    expect(classifyRegistryStatus("compacting")).toBeNull();
    expect(classifyRegistryStatus(undefined)).toBeNull();
    expect(classifyRegistryStatus(3)).toBeNull();
  });
});

describe("readSessionRegistry", () => {
  let dir: string;
  let cwd: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cc-registry-"));
    // A cwd whose transcript dir does not exist, so transcriptPath stays null unless a test creates it.
    cwd = join(dir, "repo");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const write = (name: string, data: unknown) =>
    writeFile(join(dir, name), typeof data === "string" ? data : JSON.stringify(data));

  it("returns an empty map when the registry does not exist", async () => {
    expect((await readSessionRegistry(join(dir, "missing"))).size).toBe(0);
  });

  it("reads status, session and cwd by pid", async () => {
    await write("123.json", { pid: 123, sessionId: "abc", cwd, status: "waiting", waitingFor: "permission prompt" });

    expect((await readSessionRegistry(dir)).get(123)).toEqual({
      status: "waiting",
      sessionId: "abc",
      cwd,
      transcriptPath: null,
    });
  });

  it("points at the transcript in the cwd's project dir only when it exists", async () => {
    const projectDir = join(dir, "projects", "-repo");
    const toProjectDir = (sessionCwd: string) => (sessionCwd === cwd ? projectDir : "/nonexistent");
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, "abc.jsonl"), "");
    await write("10.json", { pid: 10, sessionId: "abc", cwd, status: "busy" });
    await write("11.json", { pid: 11, sessionId: "no-transcript-yet", cwd, status: "idle" });

    const registry = await readSessionRegistry(dir, toProjectDir);

    expect(registry.get(10)?.transcriptPath).toBe(join(projectDir, "abc.jsonl"));
    expect(registry.get(11)?.transcriptPath).toBeNull();
  });

  it("skips half-written, invalid and foreign files", async () => {
    await write("1.json", '{"pid": 1, "sessionId": "a"');
    await write("2.json", { pid: "2", sessionId: "b", cwd, status: "idle" });
    await write("3.json", { pid: 3, cwd, status: "idle" });
    await write("4.abcdef.key", "secret");
    await write("notes.json", { pid: 5, sessionId: "e", cwd, status: "idle" });
    await mkdir(join(dir, "6.json"));

    expect((await readSessionRegistry(dir)).size).toBe(0);
  });

  it("keeps an entry with an unknown status, with null status", async () => {
    await write("7.json", { pid: 7, sessionId: "g", cwd, status: "compacting" });

    expect((await readSessionRegistry(dir)).get(7)?.status).toBeNull();
  });
});
