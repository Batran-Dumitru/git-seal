import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { client, isSealed } from "../src/git-seal.ts";

test("real git, real 1Claw: sealed in the repo, readable with the key, ciphertext without it", { skip: process.env.ONECLAW_SMOKE !== "1" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "git-seal-")), name = `smoke-${Date.now()}`, cli = resolve("src/cli.ts");
  const base: NodeJS.ProcessEnv = { ...process.env, ONECLAW_AGENT_API_KEY: "" };
  const sh = (cwd: string, cmd: string, args: string[], env = base) => execFileSync(cmd, args, { cwd: join(dir, cwd), env, stdio: ["ignore", "pipe", "pipe"] });
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  try {
    sh(".", "git", ["init", "-q", "a"]);
    sh("a", "node", [cli, "init", name]); sh("a", "node", [cli, "add", "*.env"]);
    for (const f of ["one.env", "two.env"]) writeFileSync(join(dir, "a", f), `${f}: a secret line\n`);
    sh("a", "git", ["add", "."]); sh("a", "git", [...id, "commit", "-qm", "x"]);
    assert.ok(isSealed(sh("a", "git", ["cat-file", "blob", "HEAD:one.env"])));
    assert.equal(sh("a", "git", ["status", "--short"]).toString(), "");
    assert.match(sh("a", "node", [cli, "status"]).toString(), /sealed\s+one\.env\nsealed\s+two\.env/);
    sh(".", "git", ["clone", "-q", "a", "b"]);
    assert.ok(isSealed(readFileSync(join(dir, "b", "one.env"))));
    assert.match(sh("b", "node", [cli, "init", name]).toString(), /unsealed 2 of 2/);
    assert.equal(readFileSync(join(dir, "b", "one.env"), "utf8"), "one.env: a secret line\n");
    assert.equal(sh("b", "git", ["status", "--short"]).toString(), "");
    // Someone without access to the key cannot commit plaintext by accident.
    writeFileSync(join(dir, "b", "one.env"), "changed\n");
    assert.throws(() => sh("b", "git", ["add", "one.env"], { ...base, ONECLAW_API_KEY: "not-a-key" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await client(process.env.ONECLAW_API_KEY!).secrets.delete(process.env.ONECLAW_VAULT_ID!, `git-seal/${name}`);
  }
});
