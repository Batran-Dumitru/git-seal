// git-seal: git stores ciphertext, your working copy has the real file, the key lives in a 1Claw vault.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { createClient, type OneclawResponse } from "@1claw/sdk";

export const API = process.env.ONECLAW_BASE_URL || "https://api.1claw.co";
export type Client = ReturnType<typeof createClient>;
export const client = (apiKey: string): Client => createClient({ baseUrl: API, apiKey });

export function must<T>(label: string, res: OneclawResponse<T>): T {
  if (res.meta?.status === 402) throw new Error(`${label}: HTTP 402 (quota or payment). Stopping, do not retry.`);
  if (res.error) throw new Error(`${label}: HTTP ${res.meta?.status} ${res.error.detail ?? res.error.message}`);
  return res.data as T;
}

const MAGIC = Buffer.from("\0GITSEAL1\0"); // the NUL makes git treat the stored file as binary
export const isSealed = (b: Buffer) => b.subarray(0, MAGIC.length).equals(MAGIC);

const sub = (key: Buffer, use: string) => Buffer.from(hkdfSync("sha256", key, "git-seal", use, 32));
/**
 * Git decides "modified or not" by comparing bytes, so the same file must always seal to the same bytes.
 * The nonce is therefore an HMAC of the content: it repeats only when the content repeats.
 */
export function seal(key: Buffer, plain: Buffer): Buffer {
  if (isSealed(plain)) return plain; // checked out without the key: hand the ciphertext back unchanged
  const iv = createHmac("sha256", sub(key, "nonce")).update(plain).digest().subarray(0, 12);
  const c = createCipheriv("aes-256-gcm", sub(key, "encrypt"), iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}
export function unseal(key: Buffer, data: Buffer): Buffer {
  if (!isSealed(data)) return data; // committed before the file was covered by .gitattributes
  const at = MAGIC.length, d = createDecipheriv("aes-256-gcm", sub(key, "encrypt"), data.subarray(at, at + 12));
  d.setAuthTag(data.subarray(at + 12, at + 28));
  return Buffer.concat([d.update(data.subarray(at + 28)), d.final()]);
}

export function parseKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("the secret at this path is not a git-seal key");
  return key;
}
export const fetchKey = async (c: Client, vault: string, path: string) => parseKey(must(`read ${path}`, await c.secrets.get(vault, path)).value);
/** Never replaces a key: files sealed with the old one could not be opened again. */
export async function createKey(c: Client, vault: string, path: string): Promise<"created" | "exists"> {
  const res = await c.secrets.get(vault, path);
  if (res.meta?.status !== 404) { parseKey(must(`read ${path}`, res).value); return "exists"; }
  must(`store ${path}`, await c.secrets.set(vault, path, randomBytes(32).toString("base64"), { type: "file" }));
  return "created";
}

// ---- git's long-running filter protocol (gitattributes(5), "Long Running Filter Process"): one process, one key read per git command
export const pkt = (data: Buffer | string) => { const b = Buffer.from(data as string); return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, "0")), b]); };
export const FLUSH = Buffer.from("0000");
const MAX = 65516;
type Read = (n: number) => Promise<Buffer | null>;
/** Everything up to the next flush packet, or null when git has closed the pipe. */
async function packets(read: Read): Promise<Buffer[] | null> {
  const out: Buffer[] = [];
  for (;;) {
    const head = await read(4);
    if (!head) return null;
    const size = parseInt(head.toString("latin1"), 16);
    if (size === 0) return out;
    if (!(size >= 4)) throw new Error("git sent a malformed packet");
    out.push(size === 4 ? Buffer.alloc(0) : (await read(size - 4)) ?? (() => { throw new Error("git closed the pipe early"); })());
  }
}
const lines = (p: Buffer[]) => p.map((b) => b.toString("utf8").replace(/\n$/, ""));

export async function serve(read: Read, write: (b: Buffer) => void, getKey: () => Promise<Buffer>, warn: (line: string) => void): Promise<void> {
  const list = (...l: string[]) => write(Buffer.concat([...l.map((x) => pkt(`${x}\n`)), FLUSH]));
  if (lines((await packets(read)) ?? [])[0] !== "git-filter-client") throw new Error("this command is started by git, not by hand");
  list("git-filter-server", "version=2");
  await packets(read);
  list("capability=clean", "capability=smudge");
  let key: Promise<Buffer> | undefined, warned = false;
  for (;;) {
    const head = await packets(read);
    if (!head) return;
    const meta = Object.fromEntries(lines(head).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const input = Buffer.concat((await packets(read)) ?? []);
    let output: Buffer;
    try {
      const passes = meta.command === "clean" ? isSealed(input) : !isSealed(input);
      output = passes ? input : (meta.command === "clean" ? seal : unseal)(await (key ??= getKey()), input);
    } catch (e) {
      const why = (e as Error).message;
      if (meta.command === "clean") { warn(`git-seal: ${meta.pathname} NOT added: ${why}`); list("status=error"); continue; } // never let plaintext through
      if (!warned) warn(`git-seal: files stay sealed: ${why}`);
      warned = true;
      output = input; // no key: the checkout still works, the file is just ciphertext
    }
    list("status=success");
    for (let i = 0; i < output.length; i += MAX) write(pkt(output.subarray(i, i + MAX)));
    write(Buffer.concat([FLUSH, FLUSH])); // end of content, then an empty list: the status above still holds
  }
}
