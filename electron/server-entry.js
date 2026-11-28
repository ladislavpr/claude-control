// Entry point of the packaged server's utility process.
// Waits for the API token from the Electron main process, puts it in this process's
// env (in memory only: `ps eww` shows the environment a process started with, not later
// changes), then loads the Next.js standalone server whose path is the first argument.
const serverPath = process.argv[2];

process.parentPort.once("message", ({ data }) => {
  if (!data || typeof data.token !== "string" || data.token.length === 0) {
    console.error("server-entry: no API token received; refusing to start");
    process.exit(1);
  }
  process.env.CLAUDE_CONTROL_TOKEN = data.token;
  require(serverPath);
});
