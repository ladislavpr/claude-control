import { constants } from "fs";
import { access, chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";

const CLAUDE_SETTINGS_PATH = join(homedir(), ".claude", "settings.json");
const HOOKS_DIR = join(homedir(), ".claude-control", "hooks");
const EVENTS_DIR = join(homedir(), ".claude-control", "events");
const HOOK_SCRIPT_PATH = join(HOOKS_DIR, "status-hook.sh");

const HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "Stop",
  "UserPromptSubmit",
  "PermissionRequest",
  "SubagentStart",
  "PostToolUseFailure",
] as const;

const HOOK_SCRIPT = `#!/bin/bash
# claude-control status hook — writes session events for real-time status detection
set -e

EVENTS_DIR="${EVENTS_DIR}"
mkdir -p "$EVENTS_DIR"

# Read JSON from stdin
INPUT=$(cat)

# Extract fields using grep/sed (no jq dependency)
HOOK_EVENT=$(echo "$INPUT" | grep -o '"hook_event_name"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"\\([^"]*\\)"$/\\1/')
SESSION_ID=$(echo "$INPUT" | grep -o '"session_id"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"\\([^"]*\\)"$/\\1/')
CWD=$(echo "$INPUT" | grep -o '"cwd"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"\\([^"]*\\)"$/\\1/')
TRANSCRIPT=$(echo "$INPUT" | grep -o '"transcript_path"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"\\([^"]*\\)"$/\\1/')

if [ -z "$SESSION_ID" ] || [ -z "$HOOK_EVENT" ]; then
  exit 0
fi

TS=$(date +%s)

# $PPID = Claude process that invoked this hook (keys the event file by PID)
echo "{\\"event\\":\\"$HOOK_EVENT\\",\\"session_id\\":\\"$SESSION_ID\\",\\"cwd\\":\\"$CWD\\",\\"transcript_path\\":\\"$TRANSCRIPT\\",\\"ts\\":$TS}" > "$EVENTS_DIR/$PPID.json"
`;

let installed: boolean | null = null;

export async function ensureHooksInstalled(): Promise<boolean> {
  if (installed !== null) return installed;

  try {
    // Create directories
    await mkdir(HOOKS_DIR, { recursive: true });
    await mkdir(EVENTS_DIR, { recursive: true });

    // Write hook script
    await writeFile(HOOK_SCRIPT_PATH, HOOK_SCRIPT, "utf-8");
    await chmod(HOOK_SCRIPT_PATH, 0o755);

    installed = await registerHooks(CLAUDE_SETTINGS_PATH, HOOK_SCRIPT_PATH);
    return installed;
  } catch (error) {
    console.warn("claude-control: failed to install hooks:", error);
    installed = false;
    return false;
  }
}

/**
 * Add the status hook for every event in HOOK_EVENTS to a Claude Code settings file.
 *
 * Never loses the user's settings: when the file is missing, unreadable, not valid JSON
 * (e.g. read half-written while Claude Code saves it) or not a JSON object, nothing is
 * written. Before a change, the current file is copied to `<file>.claude-control-backup`,
 * and the new content replaces it atomically (temp file + rename), following a symlinked
 * settings file to its target.
 *
 * @param settingsPath - Path of the Claude Code `settings.json`
 * @param hookCommand - Command of the hook to register
 * @returns Whether the hooks are registered afterwards
 */
export async function registerHooks(settingsPath: string, hookCommand: string): Promise<boolean> {
  let targetPath: string;
  let raw: string;
  try {
    targetPath = await realpath(settingsPath);
    raw = await readFile(targetPath, "utf-8");
  } catch {
    console.warn("claude-control: settings.json is missing or unreadable, hooks not installed");
    return false;
  }

  let settings: unknown;
  try {
    settings = JSON.parse(raw);
  } catch {
    console.warn("claude-control: settings.json is not valid JSON, left untouched; hooks not installed");
    return false;
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    console.warn("claude-control: settings.json is not a JSON object, left untouched; hooks not installed");
    return false;
  }

  const settingsObject = settings as Record<string, unknown>;
  const hooks = (settingsObject.hooks ?? {}) as Record<string, unknown[]>;
  let changed = false;

  for (const event of HOOK_EVENTS) {
    const existing = hooks[event] ?? [];
    // Check if our hook is already registered
    const alreadyRegistered = (existing as Array<{ hooks?: Array<{ command?: string }> }>).some((entry) =>
      entry.hooks?.some((h) => h.command === hookCommand),
    );

    if (!alreadyRegistered) {
      const matcher = event === "PostToolUseFailure" ? "Bash" : "";
      const newEntry = {
        matcher,
        hooks: [
          {
            type: "command",
            command: hookCommand,
            timeout: 5,
            async: true,
          },
        ],
      };
      hooks[event] = [...(existing as unknown[]), newEntry];
      changed = true;
    }
  }

  if (!changed) return true;

  try {
    await access(targetPath, constants.W_OK);
  } catch {
    console.warn("claude-control: settings.json is not writable, hooks not installed");
    return false;
  }

  settingsObject.hooks = hooks;
  const { mode } = await stat(targetPath);
  const tempPath = `${targetPath}.claude-control-tmp-${process.pid}`;
  await writeFile(`${targetPath}.claude-control-backup`, raw, { encoding: "utf-8", mode });
  try {
    await writeFile(tempPath, JSON.stringify(settingsObject, null, 2) + "\n", { encoding: "utf-8", mode });
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
  return true;
}

export function areHooksInstalled(): boolean {
  return installed === true;
}
