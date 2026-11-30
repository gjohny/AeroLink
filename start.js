const { execSync, execFileSync, spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const isWin = process.platform === "win32";
const backendDir = path.join(__dirname, "backend");
const frontendDir = path.join(__dirname, "frontend");

console.log("⚙️ Setting up backend...");

const pythonCandidates = process.env.AEROLINK_PYTHON
  ? [process.env.AEROLINK_PYTHON]
  : isWin
    ? ["py", "python"]
    : ["python3.12", "python3.13", "python3.11", "python3.10", "python3", "python"];
const pythonCommand = pythonCandidates.find((candidate) => {
  try {
    execFileSync(candidate, ["-c", 'import sys, hashlib; raise SystemExit(sys.version_info < (3, 10) or not hasattr(hashlib, "scrypt"))'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});
if (!pythonCommand) {
  throw new Error("Python 3.10+ with scrypt support is required. Set AEROLINK_PYTHON to its executable path.");
}

if (!fs.existsSync(path.join(backendDir, "venv"))) {
  execFileSync(pythonCommand, ["-m", "venv", "venv"], { cwd: backendDir, stdio: "inherit" });
}

// Copy .env if it doesn't exist
const envPath = path.join(backendDir, ".env");
const examplePath = path.join(backendDir, ".env.example");

if (!fs.existsSync(envPath) && fs.existsSync(examplePath)) {
  fs.copyFileSync(examplePath, envPath);
}

const envContents = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
if (!process.env.SECRET_KEY && !/^SECRET_KEY=.+$/m.test(envContents)) {
  const secretLine = `SECRET_KEY=${crypto.randomBytes(32).toString("hex")}`;
  const updatedEnv = /^SECRET_KEY=.*$/m.test(envContents)
    ? envContents.replace(/^SECRET_KEY=.*$/m, secretLine)
    : `${envContents.trimEnd()}\n${secretLine}\n`;
  fs.writeFileSync(envPath, updatedEnv);
}

const pythonPath = isWin
  ? path.join(backendDir, "venv", "Scripts", "python.exe")
  : path.join(backendDir, "venv", "bin", "python");

try {
  execFileSync(pythonPath, ["-c", 'import sys, hashlib; raise SystemExit(sys.version_info < (3, 10) or not hasattr(hashlib, "scrypt"))'], { stdio: "ignore" });
} catch {
  throw new Error("backend/venv needs Python 3.10+ with scrypt. Recreate the virtual environment using a supported Python.");
}

execFileSync(pythonPath, ["-m", "pip", "install", "-r", "requirements.txt"], { cwd: backendDir, stdio: "inherit" });

console.log("⚙️ Setting up frontend...");
execSync(isWin ? "npm.cmd install" : "npm install", { cwd: frontendDir, stdio: "inherit" });

execFileSync(pythonPath, ["-c", "from app import create_app; create_app()"], { cwd: backendDir, stdio: "inherit" });

console.log("🚀 Starting API, frontend, and weather worker...");
console.log(`Backend: http://127.0.0.1:${process.env.AEROLINK_API_PORT || "5000"}`);

const api = spawn(pythonPath, ["run.py"], { cwd: backendDir, stdio: "inherit" });
const weatherWorker = spawn(pythonPath, ["-m", "flask", "--app", "run:app", "weather-worker"], { cwd: backendDir, stdio: "inherit" });
const frontend = spawn(isWin ? "npm.cmd" : "npm", ["run", "dev"], { cwd: frontendDir, stdio: "inherit", shell: isWin });

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  api.kill("SIGTERM");
  frontend.kill("SIGTERM");
  weatherWorker.kill("SIGTERM");
  setTimeout(() => process.exit(0), 1000);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

for (const [name, child] of [["Backend", api], ["Frontend", frontend], ["Weather worker", weatherWorker]]) {
  child.on("error", (error) => {
    console.error(`${name} failed to start:`, error.message);
    shutdown();
  });
}
