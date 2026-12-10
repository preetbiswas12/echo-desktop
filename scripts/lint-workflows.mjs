/*
 * Cross-platform replacement for the upstream POSIX `find | xargs action-validator`
 * pipeline in package.json's lint:workflows script: validates any GitHub
 * workflow YAML files with action-validator, and skips cleanly when the
 * workflows directory is absent (Echo ships no GitHub workflows).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const dir = path.join(".github", "workflows");
if (!existsSync(dir)) {
    console.log("lint:workflows: .github/workflows does not exist — nothing to validate");
    process.exit(0);
}

const files = readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f));
for (const file of files) {
    const full = path.join(dir, file);
    console.log(`Linting ${full}`);
    // shell: needed on Windows so the .cmd shim of action-validator resolves
    execFileSync("action-validator", [full], {
        stdio: "inherit",
        shell: process.platform === "win32",
    });
}
console.log(`lint:workflows: validated ${files.length} file(s)`);
