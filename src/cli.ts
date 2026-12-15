#!/usr/bin/env node
// git-seal init <name>          use (or create) the key at git-seal/<name> and set up this clone
// git-seal add <pattern>...     seal files that match, from now on
// git-seal status               which tracked files are sealed in git
// git-seal filter               started by git
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, createKey, fetchKey, isSealed, serve } from "./git-seal.ts";

const git = (...args: string[]) => execFileSync("git", args, { maxBuffer: 1 << 30 });
const conf = (k: string) => { try { return git("config", "--get", k).toString().trim(); } catch { return ""; } };
const self = resolve(import.meta.filename);
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The 1Claw key comes from the environment, or from the file given at init. It is never written to the repo or to git config. */
function apiKey(): string {
  const file = conf("git-seal.envfile");
  if (file && existsSync(file)) process.loadEnvFile(file); // does not override what is already set
  return process.env.ONECLAW_AGENT_API_KEY || process.env.ONECLAW_API_KEY || (() => { throw new Error("set ONECLAW_AGENT_API_KEY"); })();
}
const vaultId = () => conf("git-seal.vault") || process.env.ONECLAW_VAULT_ID || (() => { throw new Error("set ONECLAW_VAULT_ID"); })();

async function reader(): Promise<(n: number) => Promise<Buffer | null>> {
  const it = process.stdin[Symbol.asyncIterator]();
  let held: Buffer = Buffer.alloc(0);
  return async (n) => {
    const parts = [held]; let size = held.length;
    while (size < n) { const r = await it.next(); if (r.done) { held = Buffer.concat(parts); return null; } parts.push(r.value); size += r.value.length; }
    const all = Buffer.concat(parts); held = all.subarray(n); return all.subarray(0, n);
  };
}

try {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "filter") {
    await serve(await reader(), (b) => void process.stdout.write(b), () => fetchKey(client(apiKey()), vaultId(), conf("git-seal.path")), (l) => console.error(l));
  } else if (cmd === "init" && /^[A-Za-z0-9_-]{1,60}$/.test(args[0] ?? "")) {
    const path = `git-seal/${args[0]}`, envFile = process.env.GIT_SEAL_ENV ? resolve(process.env.GIT_SEAL_ENV) : "";
    if (envFile) git("config", "git-seal.envfile", envFile);
    const made = await createKey(client(apiKey()), vaultId(), path);
    git("config", "git-seal.vault", vaultId());
    git("config", "git-seal.path", path);
    git("config", "filter.git-seal.process", `${quote(process.execPath)} ${quote(self)} filter`);
    git("config", "filter.git-seal.required", "true"); // if sealing fails, git add fails
    console.log(made === "created" ? `new key stored in 1Claw at ${path}` : `using the key in 1Claw at ${path}`);
    // Files that were checked out before the filter existed are still ciphertext: check them out again.
    const root = git("rev-parse", "--show-toplevel").toString().trim();
    const sealed = git("ls-files", "-z", "--full-name", ":/").toString().split("\0").filter((f) => f && existsSync(join(root, f)) && isSealed(readFileSync(join(root, f))));
    if (sealed.length) {
      // The index remembers these files as unchanged, so git would skip them. Drop the stat data first.
      for (const f of sealed) execFileSync("git", ["update-index", "--cacheinfo", git("ls-files", "-s", "--", f).toString().split(/\s/).slice(0, 2).join(",") + "," + f], { cwd: root });
      execFileSync("git", ["checkout-index", "--force", "--", ...sealed], { cwd: root, stdio: "inherit" });
      const open = sealed.filter((f) => !isSealed(readFileSync(join(root, f)))).length;
      execFileSync("git", ["status", "--short"], { cwd: root, stdio: "ignore" });
      console.log(`unsealed ${open} of ${sealed.length} files`);
    }
  } else if (cmd === "add" && args.length) {
    if (!conf("filter.git-seal.process")) throw new Error("run git-seal init <name> first");
    const root = git("rev-parse", "--show-toplevel").toString().trim();
    for (const p of args) {
      if (/[\s"]/.test(p) || p.startsWith("!")) throw new Error(`pattern "${p}" is not supported`);
      appendFileSync(join(root, ".gitattributes"), `${p} filter=git-seal -text\n`);
      console.log(`${p}: sealed from the next git add`);
    }
  } else if (cmd === "status") {
    for (const f of git("ls-files", "-z", ":(attr:filter=git-seal)").toString().split("\0").filter(Boolean)) {
      const ok = isSealed(git("cat-file", "blob", `:./${f}`));
      console.log(`${ok ? "sealed   " : "PLAINTEXT"}  ${f}`);
      if (!ok) process.exitCode = 1;
    }
  } else throw new Error("usage: git-seal init <name> | add <pattern>... | status");
} catch (e) {
  console.error(`git-seal: ${(e as Error).message}`);
  process.exitCode = 1;
}
