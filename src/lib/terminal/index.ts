export type { CreateSessionPublicOpts as CreateSessionOpts } from "./adapters";
export {
  closeSession,
  createSession,
  focusSession,
  raiseSession,
  listTmuxSessions,
  sendKeystroke,
  sendText,
} from "./adapters";
export {
  buildProcessTree,
  detectAllTmuxPanes,
  detectTerminal,
  detectTmuxClients,
  evictStaleTerminalCache,
  findClaudePidsFromTree,
  findTerminalInTree,
  getTerminalAppName,
  getTtyForPid,
  getTtysForPids,
  matchTerminal,
  resolveTerminal,
} from "./detect";
export type {
  ProcessTreeEntry,
  TerminalApp,
  TerminalInfo,
  TerminalOpenIn,
  TmuxClientInfo,
  TmuxPaneInfo,
} from "./types";
