// Entry point of the packaged server's utility process.
// Waits for the API token from the Electron main process and keeps it in a global slot,
// never in process.env: every child the server spawns (ps, git, osascript, terminals running
// new Claude sessions) inherits process.env, and `ps eww` shows a child's environment.
// Then loads the Next.js standalone server whose path is the first argument.
const { tokenGlobalKey } = require("./api-constants.json");

const serverPath = process.argv[2];

process.parentPort.once("message", ({ data }) => {
  if (!data || typeof data.token !== "string" || data.token.length === 0) {
    console.error("server-entry: no API token received; refusing to start");
    process.exit(1);
  }
  globalThis[Symbol.for(tokenGlobalKey)] = data.token;
  require(serverPath);
});
