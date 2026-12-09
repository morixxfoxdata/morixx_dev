// netlify dev をリポジトリ直下の .env を読み込んだ状態で起動する
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = new URL("../../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const child = spawn("npx", ["--yes", "netlify-cli@27.23.1", "dev", "--offline", "--skip-gitignore", "--functions", fileURLToPath(new URL("../netlify/functions", import.meta.url)), ...process.argv.slice(2)], {
  stdio: "inherit",
  cwd: new URL("..", import.meta.url),
  env: { ...process.env, NETLIFY_TELEMETRY_DISABLED: "1" },
});
child.on("exit", (code) => process.exit(code ?? 1));
