const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { basename, join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const targets = {
  web: ["apps/web/server.js", "3000"],
  users: ["services/users/server.js", "3001"],
  equipment: ["services/equipment/server.js", "3002"],
  loans: ["services/loans/server.js", "3003"],
};

function checkFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const localAuthFile = basename(directory) === "supabase" && /^(?:config\.(?:toml|jsonc)|\.temp)$/.test(entry.name);
    assert(!localAuthFile && !/^(?:\.env(?:\.|$)|\.npmrc$|\.ssh$|\.vercel$|credentials(?:\.|$)|secrets(?:\.|$))|\.(?:dpapi|dump|bak|backup|p12|pfx)$/i.test(entry.name),
      "Credential file, backup, or local Auth artifact found in the runtime image");
    if (entry.isDirectory()) checkFiles(join(directory, entry.name));
  }
}

async function verify() {
  const target = process.argv[2];
  assert(Object.hasOwn(targets, target), "Unknown UniTrack image target");
  const [entrypoint, port] = targets[target];
  assert(process.getuid() === 1000 && process.getgid() === 1000, "Expected non-root UID and GID 1000");
  assert(process.env.PORT === port, "Unexpected application port");
  assert(!Object.keys(process.env).some(name => /^(?:DATABASE_URL|UNITRACK_TEST_DATABASE_URL|INTERNAL_JWT_SECRET|(?:NEXT_PUBLIC_)?SUPABASE_|PGPASSWORD)/.test(name)),
    "Unexpected database or Auth environment in the runtime image");
  checkFiles("/app");

  const server = spawn(process.execPath, [entrypoint], { stdio: "ignore" });
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      assert(server.exitCode === null && server.signalCode === null, "Application exited before becoming healthy");
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.status === 200) {
        console.log(`${target}: non-root runtime, artifact check, and /health HTTP 200 passed`);
        return;
      }
      await wait(250);
    }
    throw new Error("Application did not return HTTP 200 from /health");
  } finally {
    server.kill();
  }
}

verify().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
