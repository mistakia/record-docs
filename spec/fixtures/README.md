# Record Protocol v2 — Conformance Fixtures

Deterministic test-vector generators for the Record Protocol v2
specification. Each generator regenerates a vector embedded in the
spec from scratch; downstream implementations can run them as
conformance checks. A divergent output here surfaces as a non-equal
vector rather than silent on-wire incompatibility with other Record
peers.

## How to run

From this directory:

```sh
npm ci --ignore-scripts   # installs the committed package-lock.json
node gen-signing-vector.mjs
node gen-content-cid-vector.mjs
node gen-envelope-vector.mjs
node gen-ac-chain-vector.mjs
node gen-current-state-vector.mjs
node gen-network-message-vector.mjs
node gen-audio-pipeline-smoke.mjs
node gen-library-address-vector.mjs
node gen-meta-log-vector.mjs
node gen-capability-vector.mjs
node gen-label-vector.mjs
node gen-fingerprint-vector.mjs
node gen-unixfs-vector.mjs
node gen-entry-acceptance-vector.mjs   # last: it reads the F10 and F12 JSON
```

Each script exits non-zero on any verification failure. `package-lock.json` is committed and resolved no newer than the lockfile-age window, so a transitive release cannot change a generator's output.

`signed-entry-builder.mjs` holds the encoding, CID, signing, access-controller chain and capability construction the F5, F9, F10 and F13 generators share.

## Machine-readable vectors

Every generator also writes its cases to `vectors/<generator-name>.json`, so an implementation in another language reads the same inputs and expected outputs instead of porting them from the spec text. Rerunning a generator rewrites its file byte for byte; a diff means the vector changed.

| File | Generator | Cases |
| --- | --- | --- |
| `vectors/signing-vector.json` | F0, F4 | signing, signed entry, child entry |
| `vectors/content-cid-vector.json` | F1 | `{hello: "world"}` content CID |
| `vectors/envelope-vector.json` | F2 | track envelope and inline About record |
| `vectors/ac-chain-vector.json` | F3 | write list, wrapper, manifest and address |
| `vectors/network-message-vector.json` | F6 | announcement and heads message JSON |
| `vectors/library-address-vector.json` | F8 | five (key, type, discriminator) addresses, three refused key encodings, and address parsing with three refused forms |
| `vectors/label-vector.json` | F12 | label records and per-pair label state |
| `vectors/unixfs-vector.json` | F7 multi-block step | 2 MiB plus 1 byte import with its leaf CIDs and root block |
| `vectors/audio-pipeline-smoke.json` | F7 | the chirp's fingerprint, track id and stripped-audio CID, with the toolchain versions |
| `vectors/current-state-vector.json` | F5 | the race set and the current-state ordering rules |
| `vectors/meta-log-vector.json` | F9 | the identity-library chain, its current state, and malformed and tolerated records |
| `vectors/capability-vector.json` | F10 | 355 accept, inert and reject verdicts over one shared capability graph, including entries rejected for their signature alone |
| `vectors/fingerprint-vector.json` | F11 | fingerprint decodes and degenerate verdicts |
| `vectors/entry-acceptance-vector.json` | F13 | receive-side entry acceptance: per library run, the entry batches delivered and the accepted, inert and rejected hashes and current state, or a refused library; bad signature encodings (among them uppercase hex, high-S and non-strict DER re-encodings of valid signatures), and grantee runs beside owner runs for envelope types, About shape and DEL types |

Each file is `{"base-secret-scan", fixture_id, generator, description, cases: [{name, inputs, expected}]}`; the first member declares the file a synthetic corpus to the base secret detector, since signing cases carry a private-key input. Bytes are lowercase hex. Protocol objects are plain JSON: an integer-valued number encodes as a CBOR integer and any other number as a CBOR float, as `@ipld/dag-cbor` does for JavaScript numbers. The spec text stays normative. `gen-unixfs-vector.mjs` repeats F7's multi-block step without ffmpeg or fpcalc, so the UnixFS profile can be checked on any machine; its leaf CIDs and root block are diagnostics that the spec does not print.

## Fixture index

| ID  | File                                | Covered sections                | Notes                                                                                |
| --- | ----------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| F0  | `gen-signing-vector.mjs`            | §3.4.5                          | ECDSA/secp256k1 entry signing over canonical dag-cbor + SHA-256.                     |
| F1  | `gen-content-cid-vector.mjs`        | §2.1, §2.3.1                    | Content CID derivation `{hello:world}` → dag-cbor → sha3-512 → base58btc CIDv1.       |
| F2  | `gen-envelope-vector.mjs`           | §2.2, §2.4, §2.6                | Track envelope round-trip; inline About record bytes + canonical-encoding hand-check. |
| F3  | `gen-ac-chain-vector.mjs`           | §3.5.1, §3.6                    | Manifest + AC wrapper + inner write-list → 3 CIDs → assembled library address.       |
| F4  | `gen-signing-vector.mjs` (extended) | §4.1.1, §4.1.2                  | Same generator as F0; emits the signed object's CID (entry.hash) and a child entry with non-empty `next`. |
| F5  | `gen-current-state-vector.mjs`      | §4.4.2                          | Three-entry race set + `(clock.time DESC, timestamp DESC, hash ASC)` ordering rule.  |
| F6  | `gen-network-message-vector.mjs`    | §5.3.2, §5.4.1                  | Announcement with signed About and profile entries verified from the JSON alone; heads message. |
| F7  | `gen-audio-pipeline-smoke.mjs`      | §5.5.1, §6.1, §6.2, §6.4        | fpcalc fingerprint (checked non-degenerate) + sha256 track_id + ffmpeg tag-strip + unixfs-v1-2025 audio CID; multi-block CID vector. The source is a 10 s chirp, since a pure sine is degenerate. Its multi-block step also runs alone, with no media toolchain, as `gen-unixfs-vector.mjs`; both share `multi-block-input.mjs`. |
| F8  | `gen-library-address-vector.mjs`    | §3.6.1, §3.6.2                  | Address from (key, type, discriminator); `library` reproduces F3; a random discriminator; identity and labels library addresses. |
| F9  | `gen-meta-log-vector.mjs`           | §4.8.1, §4.8.2                  | Signed identity-library entries: library, link, pin and profile PUTs and a link DEL; current state per (type, key); profile shape and growth rules. |
| F10 | `gen-capability-vector.mjs`         | §3.5.4 – §3.5.10                | Capability, write, revocation; reference verifier with accept, inert, and reject cases, including delegation, label records under `write_label` and `prefix`, the labels library, and entries whose signature alone fails. `RECORD_FIXTURES_SKIP_SIGNATURE_CHECK=1` runs the mutation control: the signature cases must flip and nothing else, and no vector is written. |
| F11 | `gen-fingerprint-vector.mjs`        | §6.1.6, §6.4.1                  | Chromaprint fingerprint decode; degenerate when one value fills 19 in 20 positions; silence (b8702767) and a pure sine reject; the chirp and music pass. |
| F12 | `gen-label-vector.mjs`              | §2.5, §4.4.2                    | Label record keys; per-pair label state with a set, an unset, a tie broken by entry hash, and labels outliving a track DEL. |
| F13 | `gen-entry-acceptance-vector.mjs`   | §2, §3.4, §3.5, §4.1-§4.4       | Receive-side acceptance of crafted entries and access-controller chains: accepted, inert and rejected entries per delivered batch, the resulting current state, and refused libraries. Covers signatures that are not hex, compact, empty or carry a trailing byte, and re-encodings of valid signatures that §3.4.4 rejects: uppercase hex, high-S, a BER long-form length, a non-minimal integer and a negative integer, and grantee runs under a capability for the envelope-type, About-shape and DEL-type cases. `RECORD_FIXTURES_SKIP_SIGNATURE_CHECK=1` runs the signature mutation control against the committed vector without writing it. |

## Toolchain pinning

F0–F6, F8–F12, the CID step of F7 and `gen-unixfs-vector.mjs` are pure JavaScript and pin to exact
dependency versions in `package.json`:

| Dependency             | Pinned version |
| ---------------------- | -------------- |
| `@ipld/dag-cbor`       | 9.2.6          |
| `@noble/curves`        | 2.0.1          |
| `@noble/hashes`        | 2.0.1          |
| `ipfs-unixfs-importer` | 17.1.1         |
| `multiformats`         | 13.4.0         |

F7 shells out to external binaries that are NOT installed by
`npm ci`. The operator's machine must provide them at exactly
these versions:

| Tool     | Pinned version | Notes                                                       |
| -------- | -------------- | ----------------------------------------------------------- |
| `ffmpeg` | 9.1            | Chirp synthesis + tag-strip per §6.2.3 reference flags.      |
| `fpcalc` | 1.6.2          | Chromaprint algorithm 2; produces the §6.1 fingerprint.      |

`gen-audio-pipeline-smoke.mjs` runs a `-version` preflight on both
binaries and aborts with a clear error if the runtime versions do
not match these pinned values — preventing a misconfigured machine
from silently rewriting spec-embedded constants.

**Cross-machine determinism is a residual known risk.** The F7
preflight verifies single-machine cross-invocation determinism only.
Downstream implementers on different OS / libc / ffmpeg-build
combinations may regenerate divergent bytes even at matching
nominal versions. If you observe an F7 verification failure on a
fresh machine, the most likely cause is a build-level difference
in ffmpeg or libchromaprint — investigate before assuming the spec
constants are stale.
