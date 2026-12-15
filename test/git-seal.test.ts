import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createKey, FLUSH, isSealed, pkt, seal, serve, unseal } from "../src/git-seal.ts";

const key = randomBytes(32), text = Buffer.from("DB_URL=postgres://demo\n");

test("sealing is reversible, hides the content and gives the same bytes every time", () => {
  for (const plain of [text, Buffer.alloc(0), randomBytes(200_000)]) {
    const s = seal(key, plain);
    assert.ok(isSealed(s)); assert.ok(unseal(key, s).equals(plain)); assert.ok(seal(key, plain).equals(s));
  }
  assert.ok(!seal(key, text).includes("postgres"));
  assert.ok(!seal(key, text).equals(seal(key, Buffer.from("DB_URL=postgres://demO\n"))));
});
test("sealed files are not sealed twice, plain files pass through unseal", () => {
  const s = seal(key, text);
  assert.ok(seal(randomBytes(32), s).equals(s)); assert.ok(unseal(key, text).equals(text));
});
test("a wrong key or a changed byte is an error, not garbage", () => {
  const s = seal(key, text); assert.throws(() => unseal(randomBytes(32), s));
  s[s.length - 1] ^= 1; assert.throws(() => unseal(key, s));
});

/** Plays git's side of the protocol. */
async function talk(requests: [string, Buffer][], getKey: () => Promise<Buffer>) {
  const stream = [pkt("git-filter-client\n"), pkt("version=2\n"), FLUSH, pkt("capability=clean\n"), pkt("capability=smudge\n"), FLUSH];
  for (const [command, body] of requests) {
    stream.push(pkt(`command=${command}\n`), pkt("pathname=a=b.env\n"), FLUSH);
    for (let i = 0; i < body.length; i += 60_000) stream.push(pkt(body.subarray(i, i + 60_000)));
    stream.push(FLUSH);
  }
  let input = Buffer.concat(stream); const out: Buffer[] = [], warned: string[] = [];
  await serve(async (n) => { if (input.length < n) return null; const b = input.subarray(0, n); input = input.subarray(n); return b; }, (b) => void out.push(b), getKey, (l) => void warned.push(l));
  const groups: Buffer[][] = [[]]; // packets split at each flush
  for (let all = Buffer.concat(out), i = 0; i < all.length;) { const n = parseInt(all.toString("latin1", i, i + 4), 16); if (n === 0) { groups.push([]); i += 4; } else { assert.ok(n <= 65520); groups.at(-1)!.push(all.subarray(i + 4, i + n)); i += n; } }
  return { groups: groups.slice(2).map((g) => Buffer.concat(g)), warned }; // without the handshake
}

test("filter: many files, one key read", async () => {
  let reads = 0; const big = randomBytes(200_000);
  const { groups } = await talk([["clean", text], ["smudge", seal(key, big)], ["clean", Buffer.alloc(0)]], async () => (reads++, key));
  assert.equal(reads, 1);
  assert.equal(groups[0].toString(), "status=success\n");
  assert.ok(unseal(key, groups[1]).equals(text)); assert.ok(groups[4].equals(big));
});
test("filter without the key: git add fails, checkout leaves ciphertext, sealed files still pass", async () => {
  const no = async () => { throw new Error("HTTP 403"); }, s = seal(key, text);
  const { groups, warned } = await talk([["clean", text], ["smudge", s], ["clean", s]], no);
  assert.equal(groups[0].toString(), "status=error\n"); // nothing of the plaintext goes back
  assert.equal(groups[1].toString(), "status=success\n"); assert.ok(groups[2].equals(s)); assert.ok(groups[5].equals(s));
  assert.match(warned[0], /a=b\.env NOT added/);
});

test("init never replaces a key", async () => {
  const sets: string[] = [], c = (status: number, value = "") => ({ secrets: { get: async () => (status === 200 ? { data: { value }, error: null, meta: { status } } : { data: null, error: { message: "no" }, meta: { status } }), set: async (_v: string, _p: string, v: string) => (sets.push(v), { data: {}, error: null, meta: { status: 201 } }) } }) as never;
  assert.equal(await createKey(c(200, key.toString("base64")), "V", "p"), "exists");
  await assert.rejects(createKey(c(403), "V", "p"), /403/);
  await assert.rejects(createKey(c(200, "hunter2"), "V", "p"), /not a git-seal key/);
  assert.equal(sets.length, 0);
  assert.equal(await createKey(c(404), "V", "p"), "created"); assert.equal(Buffer.from(sets[0], "base64").length, 32);
});
