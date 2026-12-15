# git-seal

Keep `prod.env` in git without showing it to everyone who can clone. Files you choose are encrypted on `git add` and decrypted on checkout. The key is in a [1Claw](https://1claw.co) vault, so there is no key file to pass around: a teammate or a CI agent gets access with one policy.

![demo](docs/demo.gif)

[Full video with sound](docs/demo.mp4)

## Why I built this

_Build log #17._

- **Goal:** Config files next to the code they belong to, in a public repo, readable only by people and agents I allow.
- **Snag:** Good encryption gives different bytes every time. Git compares bytes, so every sealed file would look modified all the time.
- **Fix:** The nonce is an HMAC of the file's content. The same file always gives the same ciphertext, and different content gets a different nonce. Git starts one process per command, so fifty files cost one key read.
- **What I learned:** If encryption fails, stop. If decryption fails, carry on. A missing key blocks `git add`, but a checkout still works and leaves ciphertext.

## How 1Claw is used

| Feature | File | Endpoint |
|---|---|---|
| Key created once, never replaced | `src/git-seal.ts` `createKey` | `PUT /v1/vaults/:id/secrets/git-seal/<name>` (`client.secrets.set`) |
| Key read just in time, once per git command, kept in memory only | `src/git-seal.ts` `fetchKey`, `serve` | `GET /v1/vaults/:id/secrets/git-seal/<name>` (`client.secrets.get`) |
| Access per teammate or agent | a read policy on `git-seal/<name>` | `POST /v1/vaults/:id/policies` |
| A record of who fetched the key | 1Claw audit log | `GET /v1/audit/events?action=secret.read` |

## Use

Node 22.18 or newer, git 2.11 or newer.

```bash
git clone https://github.com/Batran-Dumitru/git-seal && cd git-seal && npm install
cp .env.example .env              # vault id and your 1Claw key
export GIT_SEAL_ENV=$PWD/.env     # init remembers this location, so later git commands find the key
alias git-seal="node $PWD/src/cli.ts"

cd ../my-repo
git-seal init my-repo             # creates the key at git-seal/my-repo, or uses the one that is there
git-seal add '*.env'              # writes .gitattributes
git add . && git commit           # sealed from here on
git-seal status                   # what is really stored in git, exit 1 if something is plaintext
```

A teammate clones, runs `git-seal init my-repo` with their own key, and the files open.

## Limits

- Files that were committed before `git-seal add` stay readable in the git history. Change those secrets.
- Removing a policy stops new key reads. Someone who already had the key could have kept it, so change the secrets inside as well.
- File names and sizes are visible, and so is the fact that two files are identical.
- `git diff` says "binary files differ" for sealed files, and git can't merge them.
- The format is AES-256-GCM with keys derived by HKDF. It was written for this project and has had no outside review.

## Tests

```bash
npm test         # mocked, no API calls
npm run smoke    # one live run (ONECLAW_SMOKE=1, about 10 calls, needs git)
```

## License

MIT
