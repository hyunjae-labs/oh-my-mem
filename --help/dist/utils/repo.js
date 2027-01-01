import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
const roots = new Map();
/**
 * The root folder that stands for a project in memory.db, as Python finds it: the
 * main checkout of the repository, also from a worktree or a subfolder of it, and
 * outside git the folder itself.
 */
export function projectRoot(folder) {
    let root = roots.get(folder);
    if (root === undefined)
        roots.set(folder, (root = findRoot(folder)));
    return root;
}
/**
 * The project of this session as memory.db names it, or null when there is none. The Claude app
 * makes a folder of its own for a session that was started without one; for a thread of a Claude
 * project the hooks note down there which project it is (claude_project in hooks/_omm_core.py).
 */
export function currentProject() {
    const folder = process.env.CLAUDE_PROJECT_DIR;
    if (!folder)
        return null;
    const root = projectRoot(folder);
    return /[\\/]Claude[\\/]scratch-workspaces(?:[\\/]|$)/.test(root) ? threadProject(folder) : root;
}
function threadProject(folder) {
    try {
        const id = readFileSync(join(folder, ".oh-my-mem", "claude_project"), "utf-8").trim();
        return /^chan_\w{10,60}$/.test(id) ? `claude:${id}` : null;
    }
    catch {
        return null;
    }
}
function findRoot(folder) {
    try {
        folder = realpathSync(folder);
        const [common, top] = execFileSync("git", ["-C", folder, "rev-parse", "--git-common-dir", "--show-toplevel"], {
            encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, windowsHide: true,
        }).split("\n");
        const gitDir = realpathSync(resolve(folder, common));
        return basename(gitDir) === ".git" ? dirname(gitDir) : realpathSync(top);
    }
    catch {
        return folder;
    }
}
