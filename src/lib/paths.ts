import { join } from "path";
import { CLAUDE_PROJECTS_DIR } from "./constants";

/**
 * Name of the folder under ~/.claude/projects that holds a working directory's transcripts.
 * Claude Code replaces every character except letters and digits with "-", so a path with
 * dots, underscores or spaces (e.g. `/Users/j.doe`) must be mapped the same way.
 */
export function workingDirToEscapedPath(workingDir: string): string {
  return workingDir.replace(/[^a-zA-Z0-9]/g, "-");
}

export function escapedPathToProjectDir(escaped: string): string {
  return join(CLAUDE_PROJECTS_DIR, escaped);
}

export function workingDirToProjectDir(workingDir: string): string {
  return escapedPathToProjectDir(workingDirToEscapedPath(workingDir));
}

export function repoNameFromPath(workingDir: string): string {
  const parts = workingDir.split("/").filter(Boolean);
  return parts[parts.length - 1] || workingDir;
}
