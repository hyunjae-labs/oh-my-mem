import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
/** Whether there is a lock file, with the PID of its owner in it, whose owner is gone. */
export function isStale(lockPath) {
    let pid;
    let writtenAt;
    try {
        pid = parseInt(readFileSync(lockPath, "utf-8"), 10);
        writtenAt = statSync(lockPath).mtimeMs;
    }
    catch {
        return false; // no lock file
    }
    // Empty: its owner is about to write its PID, or ended before it could
    if (!(pid > 0))
        return Date.now() - writtenAt > 5000;
    if (!isProcessAlive(pid))
        return true;
    // The PID can belong to another process by now, e.g. after a restart of the computer
    const startedAt = processStartTime(pid);
    return startedAt !== null && startedAt > writtenAt + 10_000;
}
/** When a process started (ms, to the second), or null if the system does not say (e.g. Windows). */
function processStartTime(pid) {
    if (pid === process.pid)
        return Date.now() - process.uptime() * 1000;
    try {
        const elapsed = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
        const match = elapsed.trim().match(/^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/); // [[days-]hours:]minutes:seconds
        if (!match)
            return null;
        const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
        return Date.now() - (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
    }
    catch {
        return null;
    }
}
function isProcessAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        // EPERM: the process exists but belongs to another user
        return err.code === "EPERM";
    }
}
