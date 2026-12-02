import { APPLESCRIPT_FOCUS_DELAY_S, SUBMIT_DELAY_MS } from "../../constants";
import type { TerminalInfo } from "../types";
import {
  escapeForAppleScript,
  execFileAsync,
  mapKeystrokeToSystemEvents,
  OSASCRIPT_TIMEOUT_MS,
  systemEventsScript,
  withFocusDelay,
} from "./shared";
import { tryFocusItermSession } from "./iterm-api";
import type { CreateSessionOpts, TerminalAdapter } from "./types";

function focusScript(ttyPath: string): string {
  const safeTty = escapeForAppleScript(ttyPath);
  // Uses a flag variable instead of `return` to break out of nested loops.
  // In AppleScript, `return` exits the entire script — when this focus script
  // is composed with an action via withFocusDelay(), `return` would prevent
  // the action (keystroke, text) from ever executing.
  return `tell application "iTerm"
  activate
  set found to false
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if tty of aSession is "${safeTty}" then
          select aWindow
          select aTab
          select aSession
          set found to true
          exit repeat
        end if
      end repeat
      if found then exit repeat
    end repeat
    if found then exit repeat
  end repeat
end tell`;
}

/**
 * Like focusScript, but without `activate`: `select` reorders the window to the front of the
 * screen, right behind the active app, while iTerm stays in the background. Prints "true" when
 * the session was raised. (`set index of aWindow` would only reorder iTerm's own windows; it
 * does not bring the window above another app's.) Never launches iTerm: a raise follows a mere
 * selection, and a cached tty may belong to an iTerm that has quit since.
 *
 * Does nothing while iTerm is the active app: a raise only places a window behind the dashboard.
 * Once a focus (the Terminal button, Enter) has activated iTerm, a raise of the previously
 * selected card arriving just after it would put that card's window in front instead.
 */
export function raiseScript(ttyPath: string): string {
  const safeTty = escapeForAppleScript(ttyPath);
  return `if application id "com.googlecode.iterm2" is not running then return false
tell application "iTerm"
  if frontmost then return false
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if tty of aSession is "${safeTty}" then
          if miniaturized of aWindow or not (visible of aWindow) then return false
          select aTab
          select aSession
          select aWindow
          return true
        end if
      end repeat
    end repeat
  end repeat
  return false
end tell`;
}

export const itermAdapter: TerminalAdapter = {
  async focus(info: TerminalInfo): Promise<void> {
    if (await tryFocusItermSession(info.tty)) return;

    await execFileAsync("osascript", ["-e", focusScript(info.tty)], { timeout: OSASCRIPT_TIMEOUT_MS });
  },

  async raise(info: TerminalInfo): Promise<boolean> {
    const { stdout } = await execFileAsync("osascript", ["-e", raiseScript(info.tty)], {
      timeout: OSASCRIPT_TIMEOUT_MS,
    });
    return stdout.trim() === "true";
  },

  async sendText(info: TerminalInfo, text: string): Promise<void> {
    const safeTty = escapeForAppleScript(info.tty);
    const asEscaped = escapeForAppleScript(text);
    const script = `tell application "iTerm"
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if tty of aSession is "${safeTty}" then
          tell aSession
            -- The text, then Enter on its own after a pause: in one burst it reads as a paste,
            -- and the Enter would only add a newline to the prompt instead of submitting it.
            write text "${asEscaped}" newline NO
            delay ${SUBMIT_DELAY_MS / 1000}
            write text ""
          end tell
          return
        end if
      end repeat
    end repeat
  end repeat
end tell`;
    await execFileAsync("osascript", ["-e", script], { timeout: OSASCRIPT_TIMEOUT_MS });
  },

  async sendKeystroke(info: TerminalInfo, keystroke: string): Promise<void> {
    // iTerm can use `write text` for simple keys without needing focus
    const writeMap: Record<string, string> = {
      return: `write text ""`,
      escape: `write text (ASCII character 27) newline NO`,
      y: `write text "y"`,
      n: `write text "n"`,
    };

    const writeCmd = writeMap[keystroke];
    if (writeCmd) {
      const safeTty = escapeForAppleScript(info.tty);
      const script = `tell application "iTerm"
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if tty of aSession is "${safeTty}" then
          tell aSession
            ${writeCmd}
          end tell
          return
        end if
      end repeat
    end repeat
  end repeat
end tell`;
      await execFileAsync("osascript", ["-e", script], { timeout: OSASCRIPT_TIMEOUT_MS });
      return;
    }

    // Arrow keys and others: focus + System Events
    const asKeystroke = mapKeystrokeToSystemEvents(keystroke);
    const action = systemEventsScript("iTerm2", asKeystroke);
    const script = withFocusDelay(focusScript(info.tty), action, APPLESCRIPT_FOCUS_DELAY_S);
    await execFileAsync("osascript", ["-e", script], { timeout: OSASCRIPT_TIMEOUT_MS });
  },

  async closeSession(info: TerminalInfo): Promise<boolean> {
    const safeTty = escapeForAppleScript(info.tty);
    const script = `tell application "iTerm"
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if tty of aSession is "${safeTty}" then
          close aSession
          return "closed"
        end if
      end repeat
    end repeat
  end repeat
end tell
return "notfound"`;
    const { stdout } = await execFileAsync("osascript", ["-e", script], { timeout: OSASCRIPT_TIMEOUT_MS });
    return stdout.trim() === "closed";
  },

  async createSession(command: string, opts: CreateSessionOpts): Promise<void> {
    const asCmd = escapeForAppleScript(command);
    const script =
      opts.openIn === "tab"
        ? `tell application "iTerm"
  activate
  tell current window
    set newTab to (create tab with default profile)
    tell current session of newTab
      write text "${asCmd}"
    end tell
  end tell
end tell`
        : `tell application "iTerm"
  activate
  set newWindow to (create window with default profile)
  tell current session of newWindow
    write text "${asCmd}"
  end tell
end tell`;
    await execFileAsync("osascript", ["-e", script], { timeout: OSASCRIPT_TIMEOUT_MS });
  },
};
