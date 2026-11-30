# Record conformance suite

A black-box suite that checks any Record node binary against the spec. It launches the binary, talks to it only through the surfaces the spec and the node contract below define, and never imports implementation code. Passing it, together with the JSON vectors in `../spec/fixtures/vectors/`, is what parity with the reference node means.

## Run it

```sh
cd conformance
RECORD_NODE_BINARY=/path/to/record-node npm test
```

- `RECORD_NODE_BINARY` names one executable. For the TypeScript reference node, write a two-line wrapper around `node dist/cli.js`, since that file is not executable.
- `RECORD_NODE_PEER_BINARY`, optional, names a second executable. When set, the replication file starts the second node of every two-node case (the reader; the writer is always `RECORD_NODE_BINARY`) and the middle node of the DHT discovery case from it, so a run shows two implementations replicate with each other. Run the replication file alone for such a pairing, without the coverage check, which needs every case file. Unset, every node runs `RECORD_NODE_BINARY`.
- Node 22.13 or later. The suite has no npm dependencies: it uses Node's built-in `fetch`, `FormData`, `WebSocket` and `node:test`.
- ffmpeg 9.1 and fpcalc 1.6.2 must be on `PATH`, the versions the F7 vectors were produced with. Ingest cases fail, never skip, when they are missing. record-node's `cli/fetch-toolchain.sh` fetches both for Linux x86_64.
- `npm test` runs the case files one at a time (`--test-concurrency=1`), then the chapter 7 coverage check as a second run. A free port the harness picks can still be taken by another process before the node binds, so a start that fails with EADDRINUSE is retried on a fresh port, up to three launches. Each content-processing case stops its nodes when it ends, and every temporary directory is removed when its case file ends. A full run takes about five minutes locally and seven in CI.
- `RECORD_CONFORMANCE_ALLOW_PUBLIC_NETWORK=1` also runs the one case that starts a node with no `--config`. Such a node runs in public mode and reaches the live Record network, so the case is off by default and in CI.

CI runs the suite against a pinned record-node commit in `../.github/workflows/conformance-suite.yml`, which also regenerates every vector and fails on any diff.

## What it checks

| Case file | Covers |
| --- | --- |
| `cases/node-contract-conformance.test.mjs` | §8.4 startup, readiness, shutdown and the data-directory lock; every config key and its observable effect |
| `cases/token-cli-conformance.test.mjs` | §8.7.3 token commands, remote-listener auth and token revocation |
| `cases/http-api-conformance.test.mjs` | chapter 7 requests on one node without ingest |
| `cases/content-processing-conformance.test.mjs` | chapter 6 ingest end to end, including F7's track id |
| `cases/replication-conformance.test.mjs` | chapters 4 and 5 between loopback nodes over libp2p (two, or three for DHT discovery) |
| `cases/vector-files-conformance.test.mjs` | every vector file's shape, a vector file for every fixture id, and every destination in `conformance-case-map.md` |
| `coverage/http-api-coverage-conformance.test.mjs` | every chapter 7 path and method was sent by some case |

Cases are titled by the spec clause they check (`§8.4.6 [MUST] ...`). A case titled `[node contract]` checks record-node's contract below, not a spec clause: config keys and their effects, CLI syntax, output and exit statuses, and how a node that runs fpcalc through `fpcalc_path` calls it (§6.1.1 also allows an equivalent library binding). A different implementation can fail those and still meet the spec. A title marked best-effort checks that something does not happen, after two sentinel round-trips rather than a fixed wait. Rules the binary does not expose (canonical encoding, signing, capability verdicts, receive-side entry acceptance) are JSON vectors in `../spec/fixtures/vectors/`, which an implementation's own tests read.

## The node contract

The spec fixes only `--port` and `--data-dir` (§8.4.2). The suite also relies on the following, which canonical, the VPS relay and the desktop application all depend on:

- `--config <file>`, a JSON object with record-node's key set: top-level keys, peer keys and the `network` object. An unknown key at any level fails the start with exit status 1. The suite keeps nodes off the public network with `"network": false` or a loopback network config (public mode, `listen` on `/ip4/127.0.0.1/tcp/0`, an explicit `bootstrap`, and mDNS, DHT, UPnP, mainline rendezvous and relay server off).
- `ytdlp_path`, a top-level config key naming the yt-dlp executable the node runs for `GET /resolve`. The node calls it with yt-dlp's arguments, the URL last, and reads one JSON record per stdout line. The resolve cases hand it a fake that answers fixed records for public IP-literal URLs, so no network is reached.
- `"dht": true` in the `network` object turns on the content network's DHT, through which a node bootstrapped from one peer discovers other peers. The discovery case runs three loopback nodes with it on; every other case keeps it off.
- Exit statuses: 0 after SIGTERM, 75 on a held data-directory lock (§8.4.6), 1 on any other start failure.
- `token issue --label <label> [--manages <address>] [--connect-uri]`, `token list` and `token revoke <id>`, each with `--data-dir`. `issue` prints only the token, or the connect URI, on stdout.
- `GET /api/network-census` when `census` is on. It is implementation-only and outside chapter 7.

## Cross-checking the vectors

`crosscheck/crosscheck-vectors.mjs` checks every vector file against the reference node's own functions, case by case, so a vector that disagrees with a working implementation is caught when it is generated rather than when another implementation fails it. CI runs it in the node job against the pinned record-node. To run it by hand against a record-node checkout with `dist/` and its dependencies installed:

```sh
RECORD_NODE_DIR=../record-node node conformance/crosscheck/crosscheck-vectors.mjs [vectors-directory]
```

It prints one line per vector file and exits non-zero on any disagreement or on a vector file it has no checker for. The audio pipeline check runs in full only when ffmpeg 9.1 and fpcalc 1.6.2 are on PATH, and otherwise compares the tool flags and pinned versions; its line says which ran.

## Where each reference case went

`conformance-case-map.md` lists all 242 of record-node's original conformance cases, each with where it now lives: a case here, a vector file and case name, or dropped with the reason. Cases that need a raw libp2p peer (hostile entries on the wire, raw gossipsub observation, a dial without the swarm key) wait for a wire-level peer this suite does not have yet.
