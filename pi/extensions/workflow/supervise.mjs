// Own the worker group even if the extension runtime vanishes. fd 3 is a
// liveness pipe; fd 4 keeps the run's flock alive until teardown completes.
import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
process.umask(0o077);
const live = new Socket({ fd: 3, readable: true, writable: false });
const proc = spawn(process.argv[2], process.argv.slice(3), {
  detached: true,
  stdio: [0, 1, 2, 4],
});
const exited = new Promise((resolve) => {
  proc.once("exit", (code) => resolve(code ?? 1));
  proc.once("error", (e) => {
    console.error(e.message);
    resolve(1);
  });
});
const lost = new Promise((resolve) => {
  live.once("end", resolve);
  live.once("error", resolve);
  process.once("SIGTERM", resolve);
  live.resume();
});
const code = await Promise.race([exited, lost.then(() => 1)]);
function signal(sig) {
  if (!proc.pid) return false;
  try {
    process.kill(-proc.pid, sig);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    throw e;
  }
}
if (signal("SIGTERM")) {
  for (let i = 0; i < 20 && signal(0); i++) await sleep(50);
  signal("SIGKILL");
}
await exited;
process.exit(code);
