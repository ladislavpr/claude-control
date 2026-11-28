import { execFile } from "child_process";
import { stat } from "fs/promises";
import { NextResponse } from "next/server";
import { isAbsolute } from "path";
import { promisify } from "util";
import { isValidKeystroke, isValidScreenIndex, isWebUrl } from "@/lib/action-validation";
import { CHROMIUM_BROWSERS } from "@/lib/close-tabs";
import { BROWSER_OPTIONS, EDITOR_OPTIONS, GIT_GUI_OPTIONS, loadConfig } from "@/lib/config";
import {
  buildProcessTree,
  detectAllTmuxPanes,
  detectTerminal,
  focusSession,
  raiseSession,
  sendKeystroke,
  sendText,
} from "@/lib/terminal";
import { escapeForAppleScript } from "@/lib/terminal/adapters/shared";
import { isClaudeProcess } from "@/lib/process-utils";

const execFileAsync = promisify(execFile);

type ActionType =
  | "focus"
  | "raise"
  | "iterm"
  | "editor"
  | "finder"
  | "git-gui"
  | "send-message"
  | "send-keystroke"
  | "open-url";

/**
 * Move the frontmost window of an app to a target screen.
 * screenIndex 0 = primary/main screen, 1 = secondary, etc.
 */
async function moveAppToScreen(appName: string, screenIndex: number): Promise<void> {
  const script = `
use framework "AppKit"

set screens to current application's NSScreen's screens()
set screenCount to count of screens

if ${screenIndex} >= screenCount then
  return "no screen"
end if

-- Get target screen frame: frame() returns {{originX, originY}, {width, height}}
set targetScreen to item (${screenIndex} + 1) of screens
set f to targetScreen's frame()
set sx to item 1 of item 1 of f as integer
set sy to item 2 of item 1 of f as integer
set sw to item 1 of item 2 of f as integer
set sh to item 2 of item 2 of f as integer

-- Primary screen height for coordinate conversion (NSScreen is bottom-left origin, AppleScript is top-left)
set pf to (item 1 of screens)'s frame()
set primaryHeight to item 2 of item 2 of pf as integer
set asY to primaryHeight - sy - sh

-- Move the frontmost window of the app to the target screen
tell application "${appName}"
  if (count of windows) > 0 then
    set bounds of front window to {sx + 50, asY + 50, sx + sw - 50, asY + sh - 50}
  end if
end tell

return "ok"
`;

  try {
    await execFileAsync("osascript", ["-l", "AppleScript", "-e", script], { timeout: 5000 });
  } catch {
    // Silently fail — window positioning is best-effort
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      action,
      path,
      pid,
      targetScreen: rawTargetScreen,
      message,
      url,
      keystroke,
    } = body as {
      action: ActionType;
      path?: unknown;
      pid?: number;
      targetScreen?: unknown;
      message?: string;
      url?: string;
      keystroke?: string;
    };

    if (!action) {
      return NextResponse.json({ error: "Missing action" }, { status: 400 });
    }

    // targetScreen ends up inside an AppleScript: accept only a small integer. null (e.g. an
    // unparsable stored preference) means "no screen", like a missing value.
    if (rawTargetScreen != null && !isValidScreenIndex(rawTargetScreen)) {
      return NextResponse.json({ error: "Invalid targetScreen" }, { status: 400 });
    }
    const targetScreen = rawTargetScreen ?? undefined;

    // "iterm" is accepted as backward compat for "focus"
    const normalizedAction = action === "iterm" ? "focus" : action;

    // editor/finder/git-gui only ever open a session's working directory. Anything else,
    // such as an .app bundle or a .command file handed to `open`, would launch a program.
    let dirPath = "";
    if (normalizedAction === "editor" || normalizedAction === "finder" || normalizedAction === "git-gui") {
      if (typeof path !== "string" || !isAbsolute(path)) {
        return NextResponse.json({ error: "Missing or relative path" }, { status: 400 });
      }
      const pathStat = await stat(path).catch(() => null);
      if (!pathStat) {
        return NextResponse.json({ error: "Path does not exist" }, { status: 404 });
      }
      if (!pathStat.isDirectory()) {
        return NextResponse.json({ error: "Path is not a directory" }, { status: 400 });
      }
      dirPath = path;
    }

    switch (normalizedAction) {
      case "focus": {
        if (!pid) {
          return NextResponse.json({ error: "Missing pid for focus action" }, { status: 400 });
        }
        const [tree, panes] = await Promise.all([buildProcessTree(), detectAllTmuxPanes()]);
        const info = await detectTerminal(pid, tree, panes);
        await focusSession(info);
        break;
      }
      case "raise": {
        if (typeof pid !== "number" || pid <= 0) {
          return NextResponse.json({ error: "Missing pid for raise action" }, { status: 400 });
        }
        const [tree, panes] = await Promise.all([buildProcessTree(), detectAllTmuxPanes()]);
        const info = await detectTerminal(pid, tree, panes);
        return NextResponse.json({ ok: true, raised: await raiseSession(info) });
      }
      case "editor": {
        const config = await loadConfig();
        const editorDef = EDITOR_OPTIONS.find((e) => e.id === config.editor);
        if (!editorDef || !editorDef.command) {
          return NextResponse.json({ error: "No editor configured" }, { status: 400 });
        }
        await execFileAsync(editorDef.command, [dirPath]);
        if (targetScreen !== undefined) {
          await new Promise((r) => setTimeout(r, 800));
          await moveAppToScreen(editorDef.processName, targetScreen);
        }
        break;
      }
      case "finder":
        await execFileAsync("open", [dirPath]);
        if (targetScreen !== undefined) {
          await new Promise((r) => setTimeout(r, 500));
          await moveAppToScreen("Finder", targetScreen);
        }
        break;
      case "git-gui": {
        const gitConfig = await loadConfig();
        const guiDef = GIT_GUI_OPTIONS.find((g) => g.id === gitConfig.gitGui);
        if (!guiDef || !guiDef.appName) {
          return NextResponse.json({ error: "No git GUI configured" }, { status: 400 });
        }
        await execFileAsync("open", ["-a", guiDef.appName, dirPath]);
        if (targetScreen !== undefined) {
          await new Promise((r) => setTimeout(r, 800));
          await moveAppToScreen(guiDef.appName, targetScreen);
        }
        break;
      }
      case "send-message":
      case "send-keystroke": {
        if (typeof pid !== "number" || pid <= 0) {
          return NextResponse.json({ error: `Missing pid for ${normalizedAction} action` }, { status: 400 });
        }
        if (normalizedAction === "send-message" ? !message : !isValidKeystroke(keystroke)) {
          return NextResponse.json({ error: "Missing message or invalid keystroke" }, { status: 400 });
        }
        // Only ever type into a Claude session, never into an arbitrary shell's terminal.
        if (!(await isClaudeProcess(pid))) {
          return NextResponse.json({ error: "PID is not a claude process" }, { status: 403 });
        }
        const [tree, panes] = await Promise.all([buildProcessTree(), detectAllTmuxPanes()]);
        const info = await detectTerminal(pid, tree, panes);
        if (normalizedAction === "send-message") {
          await sendText(info, message!);
        } else {
          await sendKeystroke(info, keystroke!);
        }
        break;
      }
      case "open-url": {
        if (!url) {
          return NextResponse.json({ error: "Missing url" }, { status: 400 });
        }
        if (!isWebUrl(url)) {
          return NextResponse.json({ error: "Only http and https URLs can be opened" }, { status: 400 });
        }
        const browserConfig = await loadConfig();
        const browserDef = BROWSER_OPTIONS.find((b) => b.id === browserConfig.browser) ?? BROWSER_OPTIONS[0];
        const escapedUrl = escapeForAppleScript(url);

        if (CHROMIUM_BROWSERS.includes(browserDef.appName)) {
          const script = `
tell application "${browserDef.appName}"
  set found to false
  repeat with aWindow in windows
    set tabIndex to 0
    repeat with aTab in tabs of aWindow
      set tabIndex to tabIndex + 1
      if URL of aTab starts with "${escapedUrl}" then
        set active tab index of aWindow to tabIndex
        set index of aWindow to 1
        activate
        set found to true
        exit repeat
      end if
    end repeat
    if found then exit repeat
  end repeat
  if not found then
    activate
    open location "${escapedUrl}"
  end if
end tell`;
          try {
            await execFileAsync("osascript", ["-e", script], { timeout: 5000 });
          } catch {
            await execFileAsync("open", ["-a", browserDef.appName, url]);
          }
        } else {
          await execFileAsync("open", ["-a", browserDef.appName, url]);
        }
        break;
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Action failed:", error);
    return NextResponse.json({ error: "Action failed" }, { status: 500 });
  }
}
