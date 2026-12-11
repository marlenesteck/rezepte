import { spawn } from "node:child_process";

export function runOcr(imagePath, { command = "tesseract", language = "deu+eng" } = {}) {
  return new Promise((resolveOcr, reject) => {
    const child = spawn(command, [imagePath, "stdout", "-l", language, "--psm", "6"], {
      windowsHide: true,
      shell: false,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", (error) => reject(new Error(`Could not start Tesseract: ${error.message}`)));
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Tesseract failed (${code}): ${Buffer.concat(stderr).toString("utf8").trim()}`));
      } else {
        resolveOcr(Buffer.concat(stdout).toString("utf8").trim());
      }
    });
  });
}
