import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

// Git for Windows can expose git.exe on PATH without adding Bash.
const gitBash =
  process.platform === "win32" && process.env.ProgramFiles
    ? join(process.env.ProgramFiles, "Git/bin/bash.exe")
    : undefined;
export const bash = gitBash && existsSync(gitBash) ? gitBash : "bash";
