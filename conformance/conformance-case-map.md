# Record conformance case map

Every static `test(` / `it(` case in record-node's `test/conformance/*.test.ts` (244 cases in 23 files), and where it lives in the language-neutral suite. Each row has one disposition:

- **runner**: a black-box case in `conformance/cases/`, named by its planned title, run against the binary `RECORD_NODE_BINARY` names over chapter 7 HTTP and WebSocket, two loopback nodes, or the token CLI.
- **vector**: a case in a JSON file under `spec/fixtures/vectors/`, named by a short case name, which each implementation's own tests read. `entry-acceptance-vector.json` (F13) carries every receive-side verdict on a crafted entry; the `vectors.test.ts` fixture self-checks map to the vector file whose generator self-checks them.
- **dropped**: no black-box or vector form, with the reason. A case needing a raw libp2p peer moves to the follow-up `build-record-wire-level-conformance-peer`.

Counts: 64 runner, 135 vector, 45 dropped. Line numbers are record-node's at the time of mapping; `capabilities.test.ts:62` is one static case that expands at runtime to one test per F10 verdict label.

Import failure cases assert an `import:error` event and no new track, and also the error code for the two failures chapter 7 names one for: `DEGENERATE_FINGERPRINT` and `TRACK_ID_COLLISION` (§6.4.1). Wall-clock rules become liveness checks where two nodes show the effect.

## ac-chain.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 52 | §3.5.1 [vector] F3 write-list, wrapper, and manifest CIDs and the assembled address match the spec | vector | `ac-chain-vector.json`: `library` |
| 63 | §3.5.1 [check] creating a chain and resolving its address returns the same write-list, for each library type | vector | `library-address-vector.json`: `recordstore-library` (with the listens, identity and labels cases: one chain per library type) |
| 75 | §3.5.1 [MUST] all three chain objects are pinned when a library loads | dropped | internal-only: pin state |
| 85 | §3.5.1 [MUST] chain objects are not unpinned while the library is in use | dropped | internal-only: pin state |
| 99 | §3.5.1 [MUST] a manifest that fails to decode or has the wrong field set rejects the library | vector | `entry-acceptance-vector.json`: `chain-manifest-malformed` |
| 112 | §3.5.1 [MUST] a manifest name that differs from the address name rejects the library | vector | `entry-acceptance-vector.json`: `chain-manifest-name-mismatch` |
| 116 | §3.5.1 [MUST] an AC wrapper that does not match the wrapper shape rejects the library | vector | `entry-acceptance-vector.json`: `chain-wrapper-malformed` |
| 121 | §3.5.1 [MUST] an AC wrapper type the implementation does not recognise rejects the library | vector | `entry-acceptance-vector.json`: `chain-wrapper-unrecognised-type` |
| 125 | §3.5.1 [MUST] a write-list that does not match the write-list shape rejects the library | vector | `entry-acceptance-vector.json`: `chain-write-list-malformed` |
| 130 | §3.5.1 [MUST] any invalid write-list element rejects the library | vector | `entry-acceptance-vector.json`: `chain-write-list-invalid-element` |
| 134 | §3.5.1 [MUST] a chain object that cannot be fetched leaves the library unopenable | vector | `entry-acceptance-vector.json`: `chain-object-missing` |
| 143 | §3.5.1 [MUST] nothing proceeds on a library without a verified chain | dropped | internal-only: type-level (an oplog takes only a resolved chain) |
| 152 | §3.5.2 [MUST] a non-static AC type refuses open, replicate, and append | vector | `entry-acceptance-vector.json`: `chain-non-static-ac-type` |
| 157 | §3.5.3 [MUST] write-lists of any length load | vector | `entry-acceptance-vector.json`: `write-list-of-any-length` |
| 164 | §3.5.3 [MUST] replicating peers verify the signer appears in the write-list | vector | `entry-acceptance-vector.json`: `signer-outside-write-list` |
| 171 | §3.5.4 [MUST] a remote entry signature is verified with entry.key before append | vector | `entry-acceptance-vector.json`: `entry-key-relabelled` |
| 182 | §3.5.4 [MUST] entry.key membership in the write-list is checked by plain string equality | vector | `entry-acceptance-vector.json`: `write-list-string-equality` |
| 193 | §3.5.4 [MUST] an entry failing either check is rejected, including one signed by a key outside the write-list | vector | `entry-acceptance-vector.json`: `bad-signature-and-outsider` |

## announcement.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 64 | §5.3.2 [MUST] announcements are JSON-encoded and published via pubsub | dropped | needs a raw libp2p peer: RECORD pubsub observer (follow-up `build-record-wire-level-conformance-peer`) |
| 77 | §5.3.2 [MUST] announced entries verify from the JSON alone, under the trust checks | vector | `network-message-vector.json`: `announced-about-tampered-ignored` (and the other `announced-*` cases) |
| 99 | §5.3.2 [MUST] announcements over 256 KiB of JSON are not sent | dropped | needs a raw libp2p peer: observes what a sender publishes, and which linked libraries fit is a SHOULD (follow-up `build-record-wire-level-conformance-peer`) |
| 130 | §5.3.2 [MUST] received announcements over 256 KiB are dropped unprocessed | dropped | needs a raw libp2p peer: oversized RECORD publisher (follow-up `build-record-wire-level-conformance-peer`) |
| 149 | §5.3.2 [MUST] announcement content is an untrusted hint until its signatures and the AC chain verify | dropped | needs a raw libp2p peer: hostile RECORD publisher (follow-up `build-record-wire-level-conformance-peer`) |
| 177 | §5.3.3 [MUST] at most one announcement per RECORD peer-join per 5 seconds per target peer | runner | `replication-conformance.test.mjs`: §5.3.3 [SHOULD] a node lists the other node's own library in GET /peers within a liveness bound of joining |
| 203 | §5.3.3 [MUST] library state changes are not re-announced on RECORD | dropped | needs a raw libp2p peer: counts RECORD messages (follow-up `build-record-wire-level-conformance-peer`) |
| 218 | §5.3.3 [MUST] a missing announcement is not taken to mean the library does not exist | runner | `replication-conformance.test.mjs`: §5.3.3 [MUST] a node linking a library whose writer has announce off still replicates it |
| 232 | a peer with announce off announces nothing, even with an About entry | runner | `replication-conformance.test.mjs`: a node with announce off is listed by its peer with no library addresses |

## audio-pipeline.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 57 | preflight: ffmpeg and fpcalc are the pinned versions | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` (`inputs.toolchain`; generator self-check) |
| 63 | the pinned ffmpeg regenerates the samples of the committed chirp | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` (`source_flags` and `source_sha256`; generator self-check) |
| 72 | fingerprint and track id | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` |
| 78 | tag-stripped bytes and their audio CID on both store backends | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` (`stripped_audio_sha256` and `audio_cid`) |
| 90 | ingest_local_file yields the F7 track id and content.hash, pinned | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] importing the F7 chirp yields its track id and audio CID, and a second import adds no track |

## capabilities.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 54 | §3.5.10 [vector] F10 capability C, write W, and revocation R hash to the spec values | vector | `capability-vector.json`: `C: k=2 may write mix/ labels until an expiry` (with the `W:` and `R:` cases, each `inputs.entry_hash`) |
| 62 | §3.5.9 [vector] F10 ${label}: ${verdict} | vector | `capability-vector.json`: `C: k=2 may write mix/ labels until an expiry` (and every other case not named `spam *`: one verdict each) |
| 67 | §4.2 [vector] F10 a grantee leaving 257 heads: every spam entry is accepted | vector | `capability-vector.json`: `spam 0` (through `spam 256`) |
| 73 | §3.5.10 [vector] F10 the effective revocations are R, RE, DR, RA, and RB | vector | `capability-vector.json`: `R: owner revokes C, having seen W` (`expected.effective` on every revocation case) |
| 78 | §4.2 [vector] F10 the fan-out branch converges to one head after O2 | vector | `capability-vector.json`: `owner append citing the last spam head and O1` (accepted, it leaves O2 the branch's only head) |
| 84 | §4.5 [MUST] merging the vector one entry at a time in clock order reaches the same state, inert entries included | vector | `entry-acceptance-vector.json`: `capability-vector-one-entry-at-a-time` |
| 95 | §4.4.2 [MUST] an inert entry takes no part in current-state resolution | vector | `capability-vector.json`: `k=2 label write under C, concurrent with R` (an inert verdict is merged with no state effect) |
| 104 | §4.2 [MUST] an append cites at most 256 heads, greatest clock.time first, and converges to one head | vector | `capability-vector.json`: `owner append citing 256 of 257 heads` (and `owner append citing all 257 heads`, rejected) |
| 124 | §4.2 [MUST] an entry whose clock.time is not one more than its next is rejected | vector | `capability-vector.json`: `label write under C with a forged clock.time` |
| 133 | §5.4.2 [MUST] an entry whose next is not in hand is rejected, and so is every descendant | vector | `entry-acceptance-vector.json`: `missing-next-rejects-descendants` |

## content-cid.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 35 | §2.1 [MUST] envelope payloads are stored as dag-cbor objects hashed with sha3-512 | vector | `content-cid-vector.json`: `hello-world` |
| 42 | §2.1 [MUST] content CID is dag-cbor, then sha3-512, then CIDv1 with dag-cbor codec, then base58btc | vector | `content-cid-vector.json`: `hello-world` (and the `*-is-not-content-cid` cases) |
| 52 | §2.1 [MUST] readers reject non-canonical dag-cbor input instead of re-encoding it | vector | `entry-acceptance-vector.json`: `non-canonical-entry-encoding` |
| 64 | §2.3.1 [MUST] {"hello":"world"} encodes to a16568656c6c6f65776f726c64 and yields CID zBwWX8pQhjGa… | vector | `content-cid-vector.json`: `hello-world` |
| 70 | §2.2.1 [vector] F2 the track payload yields the spec content CID, and the envelope and About record the spec bytes | vector | `envelope-vector.json`: `track` (and `about`) |

## content-processing.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 83 | §6.1.1 [MUST] fingerprints come from Chromaprint | runner | `content-processing-conformance.test.mjs`: §6.1.1 [MUST] an imported F7 chirp gets the track id sha256 of the F7 fingerprint |
| 88 | §6.1.2 [MUST] Chromaprint algorithm 2 is used | runner | `content-processing-conformance.test.mjs`: [node contract] when the node runs fpcalc through fpcalc_path, it passes -algorithm 2 (§6.1.2) |
| 94 | §6.1.2 [MUST] no fingerprint-affecting parameter is overridden; only the binary path is configurable | runner | `content-processing-conformance.test.mjs`: [node contract] when the node runs fpcalc through fpcalc_path, it passes no fingerprint-affecting option beyond -json -algorithm 2 (§6.1.2) |
| 102 | §6.1.2 [MUST] algorithm 2 is requested explicitly, whatever the tool default | runner | `content-processing-conformance.test.mjs`: [node contract] when the node runs fpcalc through fpcalc_path, every call during an import names -algorithm 2 explicitly (§6.1.2) |
| 109 | §6.1.2.1 [MUST] the fingerprint is identical regardless of tags, artwork, or container framing | runner | `content-processing-conformance.test.mjs`: §6.1.2.1 [MUST] tagged, retagged and remuxed .mka copies import to the F7 track id |
| 117 | §6.1.2.1 [MUST] files with the same samples and different tags yield the same fingerprint and track id | runner | `content-processing-conformance.test.mjs`: §6.1.2.1 [MUST] copies with different titles import to one track id |
| 127 | §6.1.2.1 [MUST] tag-stripped audio is never fed to the fingerprinter | runner | `content-processing-conformance.test.mjs`: [node contract] when the node runs fpcalc through fpcalc_path, fpcalc receives the uploaded tagged bytes, not stripped audio (§6.1.2.1) |
| 133 | §6.1.3 [MUST] the fingerprint is the fpcalc string output | runner | `content-processing-conformance.test.mjs`: §6.1.3 [MUST] the track id is sha256 of fpcalc's printed fingerprint for the uploaded file |
| 140 | §6.1.5 [MUST] sha256(fpcalc(tagged)) equals sha256(fpcalc(strip_tags(tagged))) | runner | `content-processing-conformance.test.mjs`: §6.1.5 [MUST] fpcalc on the served audio yields the imported track id |
| 149 | §6.2.1 [MUST] the tag-stripped copy is what gets uploaded | runner | `content-processing-conformance.test.mjs`: §6.2.1 [MUST] a tagged copy's audio_cid is the F7 audio CID and its size the chirp's |
| 158 | §6.2.1 [MUST] tag stripping is deterministic, lossless, and byte-preserving | runner | `content-processing-conformance.test.mjs`: §6.2.1 [MUST] GET /audio/{cid} for tagged and retagged imports returns the chirp bytes exactly |
| 166 | §6.2.2 [MUST] tag stripping copies audio streams only | runner | `content-processing-conformance.test.mjs`: §6.2.2 [MUST] served audio of a covered import holds one audio stream and no picture stream |
| 173 | §6.2.2 [MUST] tag stripping preserves audio bytes exactly | runner | `content-processing-conformance.test.mjs`: §6.2.2 [MUST] served audio packets equal the tagged source's audio packets |
| 181 | §6.2.2 [MUST] tag stripping removes all metadata | runner | `content-processing-conformance.test.mjs`: §6.2.2 [MUST] served audio carries no title, artist, album or picture metadata |
| 190 | §6.2.2 [MUST] tag stripping suppresses the encoder-version tag | runner | `content-processing-conformance.test.mjs`: §6.2.2 [MUST] served audio carries no Lavf or Lavc encoder tag |
| 197 | §6.3.1 [MUST] content.tags carries acoustid_fingerprint | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` (its `fingerprint`; chapter 7's Track exposes no fingerprint, so the runner cannot check it) |
| 201 | §6.3.2 [MUST] missing format fields are omitted or null, never coerced to 0 | runner | `content-processing-conformance.test.mjs`: §6.3.2 [MUST] an untagged import lists title and bpm null and the decoded duration_seconds |
| 210 | §6.3.3 [MUST] each artwork element is a CID | runner | `content-processing-conformance.test.mjs`: §6.3.3 [MUST] a copy with two covers lists two distinct artwork CIDs, each served by GET /images/{cid} |
| 221 | §6.3.3 [MUST] a file with no artwork yields an empty artwork array | runner | `content-processing-conformance.test.mjs`: §6.3.3 [MUST] an import with no cover lists an empty artwork array |
| 226 | §6.3.4 [MUST] artwork is not embedded in the tag-stripped audio | runner | `content-processing-conformance.test.mjs`: §6.3.4 [MUST] served audio of a covered import holds no picture |
| 235 | §6.4.1 [MUST] ingest is rejected on an empty fingerprint, fingerprinter error, or no decodable audio | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] text, a silent video, 0.1 s of silence and a missing file each end in import:error with no new track |
| 252 | §6.4.1 [MUST] sha256("") is never used as a fallback track id | vector | `fingerprint-vector.json`: `empty string (no track id)` |
| 256 | §6.4.1 [MUST] the stored duration is the decoded duration, not the container's | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] a WAV with a zeroed data-chunk size imports with the decoded duration_seconds |
| 265 | §6.4.1 [MUST] ingest is rejected when the decoded sample count is zero | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] a zero-sample WAV ends in import:error with no new track |
| 271 | §6.4.1 [MUST] ingest is rejected when the fingerprint is degenerate (§6.1.6) | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] ten seconds of silence ends in import:error with no new track |
| 279 | §6.4.1 [MUST] an ingest whose decoded duration differs by more than 30 s from the entry with its id is refused | runner | `content-processing-conformance.test.mjs`: §6.4.1 [MUST] a 170 s import sharing a track id with a 130 s track ends in import:error, and a 150 s one adds nothing |
| 302 | §6.4.2 [MUST] the resolver url field is stripped before persistence | dropped | URL ingest: the download guard refuses loopback and resolution needs yt-dlp |
| 327 | §6.4.2 [check] a source already in the library returns its track without a download | dropped | URL ingest: the download guard refuses loopback and resolution needs yt-dlp |
| 349 | §6.4.3 [MUST] CID ingest validates the §2.4.1 required fields before accepting | runner | `content-processing-conformance.test.mjs`: §6.4.3 [MUST] POST /tracks adopts the imported content_cid and refuses an audio or artwork CID |
| 370 | §6.5 [MUST] a listen write without trackId is rejected | runner | `http-api-conformance.test.mjs`: §2.7 §6.5 [MUST] POST /listens without track_id fails with 400 |
| 377 | §6.5 [MUST] listen entries cannot be deleted | runner | `http-api-conformance.test.mjs`: §2.7 §2.8.2 §6.5 [MUST] DELETE /tracks/{id} targeting the listens library fails and the listen stays |

## data-model.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 38 | §2.2 [MUST] envelope timestamp is milliseconds since the Unix epoch and no other unit | vector | `entry-acceptance-vector.json`: `envelope-timestamp-not-integer-ms` |
| 48 | §2.2 [MUST] envelope v is 1 | vector | `entry-acceptance-vector.json`: `envelope-v-not-1` |
| 53 | §2.2 [MUST] envelope type is exactly "track" | vector | `entry-acceptance-vector.json`: `envelope-type-not-track` |
| 59 | §2.2 [MUST] envelope content is a base58btc CID per §2.1 | vector | `entry-acceptance-vector.json`: `envelope-content-not-base58btc-cid` |
| 66 | §2.2 [MUST] writers add no envelope extras | vector | `envelope-vector.json`: `track` (`envelope_cbor_hex` holds the five envelope fields only) |
| 70 | §2.2 [MUST] receivers ignore unknown envelope extras and neither persist nor forward them | vector | `entry-acceptance-vector.json`: `envelope-extras-ignored` |
| 80 | §2.4.1 [MUST] track content carries hash, size, tags.acoustid_fingerprint, audio, artwork array, and resolver array | vector | `envelope-vector.json`: `track-content-missing-hash` (and the other `track-content-*` negative cases) |
| 95 | §2.4.2 [MUST] resolver entries never persist a streaming url, and received entries carrying one are rejected | vector | `envelope-vector.json`: `resolver-streaming-url` (negative case) |
| 100 | §2.4.2 [MUST] (extractor, id) uniquely identifies an external source pointer | vector | `envelope-vector.json`: `resolver-duplicate-source-pointer` (negative case, with `resolver-distinct-source-pointers`) |
| 107 | §2.5 [MUST] a label record is a PUT keyed by the sha256 of its dag-cbor value | vector | `label-vector.json`: `label-state` |
| 115 | §2.5 [MUST] a label pair names a 64-lowercase-hex track id and a label in NFC of 1 to 128 UTF-8 bytes with no control character | runner | `http-api-conformance.test.mjs`: §2.5 [MUST] PATCH /tracks/{id}/tags refuses an empty, over-128-byte or control-character label and a malformed track id with 400 |
| 128 | §2.5 [MUST] a label record names at least one pair, each at most once across set and unset | runner | `http-api-conformance.test.mjs`: §2.5 [MUST] PATCH /tracks/{id}/tags with no change, or a label both added and removed, fails with 400 |
| 135 | §2.5 [MUST] a receiver rejects a label record carrying a field §2.5 does not define | vector | `entry-acceptance-vector.json`: `label-record-undefined-field` |
| 141 | §2.6 [MUST] an About record is a PUT keyed by sha256("about") carrying a name of 1 to 128 UTF-8 bytes | runner | `http-api-conformance.test.mjs`: §2.6 [MUST] POST /libraries/{address}/about refuses an empty or over-128-byte name with 400 |
| 150 | §2.6 [MUST] a receiver rejects an About record that breaks its shape, such as a v1 About envelope | vector | `entry-acceptance-vector.json`: `about-record-bad-shape` |
| 160 | §2.8.1 [MUST] a labels library admits label and About records only | vector | `entry-acceptance-vector.json`: `labels-library-non-label-records` |
| 174 | §2.7 [MUST] listens entries cannot be deleted | runner | `http-api-conformance.test.mjs`: §2.7 §2.8.2 §6.5 [MUST] DELETE /tracks/{id} targeting the listens library fails and the listen stays |
| 182 | §2.7 [MUST] a listen write without trackId is rejected | runner | `http-api-conformance.test.mjs`: §2.7 §6.5 [MUST] POST /listens without track_id fails with 400 |
| 189 | §2.7 a listen carries a matching clientListenId | runner | `http-api-conformance.test.mjs`: §2.7 a listen posted with a client_listen_id is listed with it |
| 197 | §2.7 [MUST] a clientListenId outside the pattern is treated as absent, and the listen is still accepted | vector | `entry-acceptance-vector.json`: `listen-client-listen-id-out-of-pattern` |
| 207 | §2.7 [MUST] a listen payload field §2.7 does not define is ignored, and the signed bytes are kept | vector | `entry-acceptance-vector.json`: `listen-undefined-field-ignored` |
| 218 | §2.8.2 [MUST] a recordstore DEL value.type is "track" | vector | `entry-acceptance-vector.json`: `recordstore-del-type-not-track` |
| 226 | §2.8.2 [MUST] About records are never deleted, and labels are unset rather than deleted | dropped | internal-only: local append guard, which no chapter 7 write can reach (receive side is data-model.test.ts:246) |
| 234 | §2.8.2 [MUST] a labels library rejects any DEL | vector | `entry-acceptance-vector.json`: `labels-library-del` |
| 241 | §2.8.2 [MUST] DEL carries no content CID | vector | `entry-acceptance-vector.json`: `del-with-content-cid` |
| 246 | §2.8.2 [MUST] a received DEL of any other type is rejected at append verification and never reaches the oplog | vector | `entry-acceptance-vector.json`: `recordstore-del-type-not-track` |
| 256 | §2.8.4 [MUST] a version 1 Log DEL and Log or About envelope from a write-list key merge with no state effect | vector | `entry-acceptance-vector.json`: `version-1-log-and-about-no-effect` |
| 271 | §2.8.2 [MUST] a listens-library DEL is rejected on local append | runner | `http-api-conformance.test.mjs`: §2.7 §2.8.2 §6.5 [MUST] DELETE /tracks/{id} targeting the listens library fails and the listen stays |
| 277 | §2.8.2 [MUST] a listens-library DEL is rejected on remote merge | vector | `entry-acceptance-vector.json`: `listens-library-del` |

## dedup.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 25 | §2.10 [MUST] tracks with the same sha256(fingerprint) are the same track | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] the chirp and a tagged copy list as one track |
| 34 | §2.10 [MUST] the fingerprint is the same regardless of tags, artwork, or container framing | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] copies with different titles and covers import to the F7 track id |
| 45 | §2.10 [MUST] tag-stripped blobs are byte-identical for the same source audio, so content.hash is stable across peers | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] two nodes importing the chirp and a covered copy hold the same audio_cid |
| 62 | §2.10 [MUST] duplicate_key is (library_address, envelope.id, envelope.content) | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] adopting a track into a second own library appends one entry there and leaves the first library unchanged |
| 77 | §2.10 [MUST] labelling a track never rewrites its envelope, so it is never a duplicate | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] labelling a track leaves its content_cid unchanged |
| 86 | §2.10 [MUST] a rejected duplicate PUT is not appended to the oplog | runner | `content-processing-conformance.test.mjs`: §2.10 [MUST] re-importing or re-adopting the same content appends nothing: the same track, content_cid, heads and length, and no track:added or library:replicated event |
| 94 | §2.10 [check] a PUT whose duplicate_key equals a live entry is rejected with an identifiable error | dropped | internal-only: error code of a local append guard |

## degenerate-fingerprint.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 55 | §6.1.6 [vector] F11 the silence fingerprint is one value repeated, and degenerate | vector | `fingerprint-vector.json`: `silence (track id b8702767...)` |
| 61 | §6.1.6 [vector] F11 the v1.0 sine is degenerate; the v1.1 chirp and music are not | vector | `fingerprint-vector.json`: `v1.0 sine (§6.1.5)` (with `v1.1 chirp (§6.1.5)` and `demo track (music)`) |
| 71 | §6.1.6 [vector] F11 the decoder inverts the generator encoder on every literal string | vector | `fingerprint-vector.json`: `demo track (music)` (every non-empty case re-encodes to its input) |
| 78 | §6.1.6 [MUST] degenerate when one value fills at least 19 in 20 positions | vector | `fingerprint-vector.json`: `19 of 20 values equal` (with `18 of 20 values equal` and `0 values`) |

## heads-exchange.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 41 | §5.4.1 [MUST] each heads element is the base58btc CID of a current head | dropped | needs a raw libp2p peer: library-topic heads observer (follow-up `build-record-wire-level-conformance-peer`) |
| 55 | §5.4.1 [MUST] heads are published on first subscribing to the library topic | dropped | needs a raw libp2p peer: library-topic heads observer (follow-up `build-record-wire-level-conformance-peer`) |
| 66 | §5.4.1 [MUST] heads are published when a new peer joins the topic | runner | `replication-conformance.test.mjs`: §5.4.1 [MUST] a node linking a library receives its existing entries within a liveness bound |
| 76 | §5.4.1 [MUST] heads are published when the local heads set changes | runner | `replication-conformance.test.mjs`: §5.4.1 [MUST] a new entry on the writer reaches the linked node within a liveness bound |
| 86 | §5.4.1 [MUST] heads are published at most once per 1000 ms per library | dropped | wall-clock timing not observable (1000 ms heads window) |
| 109 | §5.4.1 [MUST] simultaneous heads triggers coalesce into one message | dropped | wall-clock timing not observable (trigger coalescing inside the heads window) |
| 124 | §5.4.1 [MUST] a heads message does not exceed 256 KiB of JSON | vector | `network-message-vector.json`: `heads-split-6000` |
| 130 | §5.4.1 [MUST] an oversized heads set splits across messages from the same trigger | vector | `network-message-vector.json`: `heads-split-6000` |
| 143 | §5.4.1 [MUST] every split heads message but the last carries incomplete: true | vector | `network-message-vector.json`: `heads-split-6000` (and `heads-empty`) |
| 150 | §5.4.1 [MUST] receivers treat a split batch as complete only after the message without incomplete: true | dropped | needs a raw libp2p peer: split heads publisher (follow-up `build-record-wire-level-conformance-peer`) |

## http-api.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 33 | §7 GET /audio/{cid} [MUST] answers a byte range 206 with Content-Range, and an unsatisfiable one 416 | runner | `content-processing-conformance.test.mjs`: §7 GET /audio/{cid} [MUST] answers a byte range 206 with Content-Range, and an unsatisfiable one 416 |
| 45 | §7 PUT /identity/profile [MUST] rejects an avatar that is not a CID (§4.8.2) | runner | `http-api-conformance.test.mjs`: §7 PUT /identity/profile [MUST] rejects an avatar that is not a CID (§4.8.2) |
| 58 | §7 POST /libraries/{address}/about [MUST] takes a name only (§2.6) | runner | `http-api-conformance.test.mjs`: §7 POST /libraries/{address}/about [MUST] takes a name only (§2.6) |
| 63 | §7 ResolverEntry [MUST] (extractor, id) uniquely identifies a source pointer (§2.4.2) | runner | `http-api-conformance.test.mjs`: [node contract] GET /resolve through a ytdlp_path yt-dlp gives two spellings of one source the same (extractor, id), and refuses a record with no id (§2.4.2) |
| 78 | §7 ResolverEntry [MUST] a streaming url is never persisted (§2.4.2) | runner | `http-api-conformance.test.mjs`: [node contract] GET /resolve through a ytdlp_path yt-dlp answers extractor and id and never the streaming url or http_headers (§2.4.2) |

## id-derivation.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 17 | §2.3.1 [vector] sha256 helper maps "hello" to 2cf24dba… | vector | `content-cid-vector.json`: `sha256-hello` |
| 21 | §2.2 [MUST] envelope id is computed per §2.3 | vector | `envelope-vector.json`: `track` (`envelope_id` from `id_source`) |
| 25 | §2.6 [MUST] the About record key is the sha256 of the UTF-8 string "about" | vector | `envelope-vector.json`: `about` |
| 30 | §2.2 [MUST] envelope id is lowercase hex | vector | `entry-acceptance-vector.json`: `envelope-id-uppercase` |
| 36 | §2.2 [MUST] envelope id is the plain sha256 hex digest with no prefix, separator, or salt | vector | `entry-acceptance-vector.json`: `envelope-id-prefixed-or-split` |
| 42 | §6.1.4 [MUST] track id hashes the fingerprint string, not its decoded bytes | vector | `envelope-vector.json`: `track` (`envelope_id` is sha256 of the `id_source` string) |
| 49 | §6.1.4 [MUST] track id is lowercase hex | vector | `envelope-vector.json`: `track` |

## identity-and-access.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 26 | §3.1 [MUST] an entry.key or write-list element that is not 66 lowercase hex starting 02 or 03 is rejected | vector | `entry-acceptance-vector.json`: `entry-key-not-compressed-hex` |
| 40 | §3.1 [MUST] uncompressed (04) and hybrid (06, 07) keys are rejected even when mathematically equivalent | vector | `library-address-vector.json`: `uncompressed-key-refused` (and `hybrid-key-refused`) |
| 46 | §3.3 [MUST] a library whose writer stopped appending stays valid | vector | `entry-acceptance-vector.json`: `abandoned-writer-entries-accepted` |
| 58 | §3.6 [MUST] a library address has the exact form /record/<manifest-cid>/<name> | vector | `library-address-vector.json`: `address-form-parses` (and the `address-*-refused` cases) |
| 68 | §3.6 [MUST] addresses are transported and compared as opaque strings | runner | `http-api-conformance.test.mjs`: §3.6 [MUST] a library address from GET /libraries round-trips unchanged through GET /libraries/{address} |
| 76 | §3.7 [MUST] library names match ^[0-9a-zA-Z-]*$ | runner | `http-api-conformance.test.mjs`: §3.6.1 [MUST] POST /identity/libraries creates an address whose discriminator matches ^[0-9a-zA-Z-]*$ and is 1 to 64 characters |
| 83 | §3.7 [MUST] library creation enforces the name character set | dropped | internal-only: construction-time refusal; the node picks the discriminator (§3.6.1), so no client can request a bad name |
| 90 | §3.6.1 [vector] F8 the address follows from (key, type, discriminator), and recordstore library reproduces F3 | vector | `library-address-vector.json`: `recordstore-library` (and the other per-type cases) |
| 101 | §3.6.2 [vector] F8 the identity library address follows from the key alone | vector | `library-address-vector.json`: `identity-identity` |
| 105 | §3.6.1 [MUST] a new discriminator matches §3.7 and is 1 to 64 characters long | runner | `http-api-conformance.test.mjs`: §3.6.1 [MUST] POST /identity/libraries creates an address whose discriminator matches ^[0-9a-zA-Z-]*$ and is 1 to 64 characters |

## identity-library.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 70 | §4.8.2 [vector] F9 ten identity-library entries sign to the spec hashes and sizes | vector | `meta-log-vector.json`: `identity-library-chain` |
| 76 | §4.8.2 [vector] F9 a pin keys on the CIDv1 base32 form of the audio CID | vector | `meta-log-vector.json`: `pin key: canonical form of a base58btc audio cid` (and `pin key: canonical form of a canonical cid`) |
| 81 | §4.8.2 [vector] F9 current state resolves per (type, key), and §4.8.3 retirement is terminal | vector | `meta-log-vector.json`: `identity-library-chain` |
| 100 | §4.8.2 [MUST] a record of a defined type that breaks its shape is rejected | vector | `entry-acceptance-vector.json`: `identity-library-malformed-records` |
| 120 | §4.8.1 [MUST] an entry signed by another key, or carrying capability_id, is rejected | vector | `entry-acceptance-vector.json`: `identity-library-foreign-signer-or-capability-id` |
| 133 | §4.8.2 [MUST] a record type this version does not define merges with no state effect | vector | `entry-acceptance-vector.json`: `identity-library-unknown-record-type` |
| 142 | §4.8.2 [vector] F9 a profile ignores fields it does not define, and a later version is an unknown record | vector | `meta-log-vector.json`: `accept: profile with an undefined field` (and `accept: profile of a later version`) |

## label-vector.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 58 | §2.5 [vector] F12 each label record key is the sha256 of its dag-cbor value, and each entry hashes to the spec value | vector | `label-vector.json`: `label-state` |
| 66 | §4.4.2 [vector] F12 label state resolves per pair, and the entry.hash tiebreak decides a tied pair | vector | `label-vector.json`: `label-state` (`tie_winner`) |
| 76 | §2.5 [vector] F12 labels outlive a DEL of their track, and apply to a track no library holds | vector | `label-vector.json`: `label-state` |
| 85 | §4.5 [MUST] F12 label state does not depend on the order entries arrive in | vector | `entry-acceptance-vector.json`: `label-vector-one-entry-at-a-time` |

## library-structure.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 40 | §4.1.1 [MUST] signed entry v is 2 | vector | `entry-acceptance-vector.json`: `signed-entry-v-not-2` |
| 48 | §4.6 [MUST] AC chain objects are pinned for each opened library | dropped | internal-only: pin state |
| 57 | §4.6 [MUST] unlink unpins the AC chain objects | dropped | internal-only: pin state |
| 68 | §4.6 [MUST] unlink unpins entry objects only this library held | dropped | internal-only: pin state and index table |
| 85 | §4.6 [MUST] unlink unpins content no other linked library references and keeps shared content | dropped | internal-only: pin state |
| 100 | §4.6 [MUST] after a restart, unlink keeps shared content before the other library's re-pin pass has run | dropped | internal-only: pin state (re-pin pass after restart) |
| 139 | §4.7 [MUST] the query database is fully derivable from the oplog | runner | `content-processing-conformance.test.mjs`: §4.7 [MUST] a node restarted with an emptied index_dir lists the same tracks, labels, About and listens |
| 182 | §4.7 [MUST] rebuilding the query database equals incremental maintenance | dropped | internal-only: index table (concurrent projection) |

## merge-ordering.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 62 | §4.4.2 [vector] F5 race set resolves to entry C | vector | `current-state-vector.json`: `race-in-order` (and `race-swapped-non-winners`) |
| 77 | §4.4.2 [MUST] clock.time orders first, then envelope timestamp, then entry hash | vector | `current-state-vector.json`: `clock-time-orders-first` (with `timestamp-breaks-clock-tie` and `entry-hash-breaks-full-tie`) |
| 90 | §4.4.2 [MUST] peers holding the same signed entries agree on the order | vector | `entry-acceptance-vector.json`: `same-entries-either-order` |
| 104 | §4.4.2 [MUST] the hash tiebreak compares raw multihash bytes, not base58btc strings | vector | `current-state-vector.json`: `entry-hash-breaks-full-tie` (and its reversed form; real CIDs sort the same as base58btc strings, so the case pins the raw-byte outcome) |
| 117 | §4.4.2 [check] a DEL that sorts first tombstones the PUT with the same key | vector | `current-state-vector.json`: `del-tombstones-put` |
| 126 | §4.4.2 [MUST] PUT and DEL effects apply only to the current entry | vector | `current-state-vector.json`: `older-put-and-del-no-effect` |
| 145 | §4.4.2 [MUST] recomputing on merge uses every known entry for the key | vector | `entry-acceptance-vector.json`: `late-lower-entry-keeps-current` |
| 156 | §4.5 [MUST] an entry failing verification is dropped and absent from the merged state | vector | `entry-acceptance-vector.json`: `unauthorised-entry-absent-from-state` |
| 168 | §4.5 [MUST] inserting an entry whose hash already exists is a no-op | vector | `entry-acceptance-vector.json`: `duplicate-entry-no-op` |
| 177 | §4.5 [MUST] merge is associative and commutative: merge(merge(A,B),C) equals merge(A,merge(B,C)) and merge(C,merge(B,A)) | vector | `entry-acceptance-vector.json`: `merge-associative-commutative` |
| 196 | §4.5 [MUST] concurrent label records resolve per pair, so two writers labelling one track both keep their labels | vector | `current-state-vector.json`: `concurrent-labels-pair-shared` (and the `concurrent-labels-pair-*` cases) |
| 216 | §4.5 [MUST] concurrent merge batches end in the same query-index state as one merge over their union | vector | `entry-acceptance-vector.json`: `split-batches-equal-union` |

## network-protocol.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 61 | §5.2 [MUST] the peer bootstraps from any one discovery mechanism alone | runner | `replication-conformance.test.mjs`: §5.2 [MUST] a node configured with only the other node's bootstrap address connects to it (GET /peers) — the mDNS half is not covered: the mDNS service tag is fixed, multicast leaves loopback, and every Record node shares one swarm key, so a test node could pair with a LAN node; mDNS is optional under §5.2 |
| 93 | §5.2 [MUST] content-network native discovery is supported | runner | `replication-conformance.test.mjs`: §5.2 [MUST] with the DHT on, a node bootstrapped from one peer comes to list a third node bootstrapped from that same peer (GET /peers) |
| 111 | §5.3.1 [MUST] peers publish and subscribe to topic RECORD, bytes 52 45 43 4f 52 44 | dropped | needs a raw libp2p peer: RECORD pubsub observer (follow-up `build-record-wire-level-conformance-peer`) |
| 127 | §5.3.1 [MUST] a library topic too long for the pubsub runtime surfaces an error instead of truncating or hashing | dropped | internal-only: in-memory topic length limit |
| 150 | §5.3.2 [vector] F6 the announcement carries the signed About and profile entries, as signed | vector | `network-message-vector.json`: `announcement` |
| 173 | §5.4.1 [vector] the single-entry heads message is the 122-byte spec JSON | vector | `network-message-vector.json`: `heads` |
| 179 | §5.5 [MUST] the peer implements the §5.5.1 libp2p profile | runner | `replication-conformance.test.mjs`: §5.5 [MUST] a track written on one node reaches the node that links its library |
| 190 | §5.5.1 [MUST] the pubsub router is gossipsub | dropped | needs a raw libp2p peer: identify protocol list (follow-up `build-record-wire-level-conformance-peer`) |
| 201 | §5.5.1 [MUST] the swarm uses the Record pre-shared key | dropped | needs a raw libp2p peer: PSK-less and wrong-key dials (follow-up `build-record-wire-level-conformance-peer`) |
| 225 | §5.5.1 [vector] F7 the fixture audio imports with unixfs-v1-2025 to its base58btc content.hash | vector | `audio-pipeline-smoke.json`: `chirp-10s-pipeline` (`audio_cid`) |
| 228 | §5.5.1 [vector] F7 a 2 MiB+1 blob imports with unixfs-v1-2025 to the multi-block CID | vector | `unixfs-vector.json`: `multi-block` |

## replication.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 68 | §5.4.3 [MUST] incremental merge batches never include entries with unfetched ancestors | dropped | internal-only: merge batch composition |
| 93 | §5.4.3 [MUST] concurrent heads messages for one library end in a state equal to some sequential merge order | vector | `entry-acceptance-vector.json`: `concurrent-branches-any-order` |
| 109 | §5.4.3 [MUST] parallelised merges uphold the §4.5 invariants | dropped | internal-only: merge concurrency |
| 129 | §5.4.4 [MUST] replication pauses for one library without closing its log | runner | `replication-conformance.test.mjs`: §5.4.4 [MUST] a disconnected library stays listed with its tracks, takes no entries while paused (best-effort: checked after two sentinel round-trips) and catches up on connect |
| 148 | §5.4.4 [MUST] pause stops heads publishing and new fetch tasks while in-flight fetches finish or time out | runner | `replication-conformance.test.mjs`: §5.4.4 [MUST] an entry written on a node to a library it has disconnected reaches the library's writer only after connect (best-effort: checked after two sentinel round-trips) |
| 182 | §5.4.4 [MUST] entries in flight at pause are recorded as unresolved | dropped | internal-only: traversal unresolved set |
| 193 | §5.4.4 [MUST] resume re-enters traversal for unresolved entries before publishing heads | dropped | internal-only: fetch and publish order |
| 218 | §5.4.4 [MUST] resume does not re-fetch entries that already landed | dropped | internal-only: fetch log |
| 237 | §5.4.5 [MUST] heads referencing unfetchable CIDs are tolerated | dropped | needs a raw libp2p peer: crafted heads message (follow-up `build-record-wire-level-conformance-peer`) |
| 255 | §5.4.5 [MUST] a per-entry timeout does not stall the replicator | dropped | needs a raw libp2p peer: withholds one block (follow-up `build-record-wire-level-conformance-peer`) |
| 273 | §5.4.5 [MUST] an unreachable library keeps its local oplog | runner | `replication-conformance.test.mjs`: §5.4.5 [MUST] a linked library keeps its tracks while its writer is stopped and catches up after the writer restarts |
| 290 | §5.4.5 [MUST] fetch failures never emit a library-removed signal | runner | `replication-conformance.test.mjs`: §5.4.5 [MUST] a stopped writer causes no library:unlinked or track:removed event and the library stays linked |

## signing-vector.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 28 | §3.4.1 [MUST] the unsigned entry has no hash field | vector | `signing-vector.json`: `unsigned-entry-stray-hash` |
| 37 | §3.4.2 [MUST] the signing input is the dag-cbor encoding of the unsigned entry | vector | `signing-vector.json`: `signing` |
| 42 | §3.4.2 [MUST] identical entry objects encode to byte-identical dag-cbor | vector | `signing-vector.json`: `unsigned-entry-reordered-keys` |
| 48 | §3.4.4 [MUST] signatures are ECDSA over secp256k1 on the SHA-256 digest, DER-encoded | vector | `signing-vector.json`: `signing` |
| 56 | §3.4.4 [MUST] a signature in uppercase hex fails verification | vector | `entry-acceptance-vector.json`: `bad-signature-encoding` |
| 61 | §3.4.4 [MUST] a signature with s above half the curve order fails verification | vector | `entry-acceptance-vector.json`: `bad-signature-encoding` |
| 68 | §3.4.5 [MUST] the test-only private key k=1 is refused as a real identity | runner | `http-api-conformance.test.mjs`: §3.4.5 [MUST NOT] the test-only private key k=1 must not be used: POST /identity/import refuses it |
| 72 | §3.4.5 [MUST] the F0 unsigned entry encodes to exactly the 468 spec bytes | vector | `signing-vector.json`: `signing` (`unsigned_cbor_hex` is 468 bytes) |
| 77 | §3.4.5 [vector] the F0 SHA-256 digest is fd55233a… | vector | `signing-vector.json`: `signing` |
| 81 | §3.4.5 [vector] the F0 RFC 6979 signature is 3045022100ab7ece3c… | vector | `signing-vector.json`: `signing` |
| 85 | §3.4.5 [vector] verify_entry_signature accepts the F0 signed entry | vector | `signing-vector.json`: `f0-signature-verifies` (and `f0-tampered-clock-fails-verification`) |
| 90 | §4.1.1 [MUST] the F0 signed entry hash is zBwWX7sbGgnam… (§4.1.1, §4.1.2) | vector | `signing-vector.json`: `signed-entry` |
| 97 | §4.1.2 [vector] the child entry with non-empty next hashes to zBwWX6N1WUQh…, with next stored as strings | vector | `signing-vector.json`: `child-entry` |

## size-bounds.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 34 | §2.8.3 [MUST] a signed entry over 256 KiB of dag-cbor is rejected | vector | `entry-acceptance-vector.json`: `signed-entry-over-256-kib` |
| 43 | §2.8.3 [MUST] an envelope payload over 1 MiB of dag-cbor is rejected | vector | `envelope-vector.json`: `payload-over-1-mib` (with `payload-under-1-mib`) |
| 48 | §2.8.3 [MUST] a label over 128 UTF-8 bytes is rejected | runner | `http-api-conformance.test.mjs`: §2.8.3 [MUST] a 130-byte label (65 é) fails with 400 and a 128-byte label is written |
| 54 | §2.8.3 [MUST] a label record has no count bound of its own: the entry bound limits it | vector | `entry-acceptance-vector.json`: `label-record-1000-and-4000-pairs` |
| 65 | §2.8.3 [MUST] oversized entries and payloads are dropped at verification time, before signature checks | dropped | internal-only: check order (both checks reject, and verdicts carry no reason) |

## traversal-bounds.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 22 | §5.4.2 [MUST] traversal tracks the set of enqueued entry hashes | dropped | internal-only: traversal enqueued set |
| 36 | §5.4.2 [MUST] an already-enqueued entry is never re-enqueued, so a cycle terminates | dropped | needs a raw libp2p peer: cyclic graph from a hostile peer (follow-up `build-record-wire-level-conformance-peer`) |
| 61 | §5.4.2 [MUST] next and refs each hold at most 256 elements | dropped | internal-only: construction-time refusal (receive side is traversal-bounds.test.ts:69) |
| 69 | §5.4.2 [MUST] an entry with more than 256 next or refs is rejected at signature verification | vector | `entry-acceptance-vector.json`: `next-or-refs-over-256` |
| 81 | §5.4.2 [MUST] a rejected fan-out entry enqueues none of its children | dropped | internal-only: traversal queue |
| 97 | §5.4.2 [MUST] in-flight fetches per library are bounded by a finite limit | dropped | internal-only: fetch concurrency |
| 120 | §5.4.2 [MUST] each fetch has a finite timeout | dropped | internal-only: fetch timeout timer |
| 139 | §5.4.2 [MUST] a timed-out entry is recorded as unresolved | dropped | internal-only: traversal unresolved set |
| 150 | §5.4.2 [MUST] a timed-out entry does not block the traversal | dropped | needs a raw libp2p peer: withholds one block (follow-up `build-record-wire-level-conformance-peer`) |
| 167 | §5.4.2 [MUST] entries with unfetched ancestors are not merged | vector | `entry-acceptance-vector.json`: `missing-ancestor-defers-descendants` |
| 206 | §5.4.2 [MUST] resume re-enters at the earliest unresolved entry without re-fetching landed entries | dropped | internal-only: traversal resume set |

## vectors.test.ts

| Line | Case | Disposition | Destination |
|---|---|---|---|
| 68 | F0 §3.4.5 signing vector | vector | `signing-vector.json`: `signing` (generator self-check) |
| 79 | F4 §4.1.1 signed-entry CID | vector | `signing-vector.json`: `signed-entry` (generator self-check) |
| 86 | F4 §4.1.2 child entry with non-empty next | vector | `signing-vector.json`: `child-entry` (generator self-check) |
| 99 | F1 §2.3.1 sha256 and content CID | vector | `content-cid-vector.json`: `hello-world` (with `sha256-hello`; generator self-check) |
| 106 | F2 §2.2.1 track envelope | vector | `envelope-vector.json`: `track` (generator self-check) |
| 116 | F2 §2.6 About record | vector | `envelope-vector.json`: `about` (generator self-check) |
| 121 | F3 §3.5.1 AC chain and §3.6 address | vector | `ac-chain-vector.json`: `library` (generator self-check) |
| 141 | F5 §4.4.2 current-state race set | vector | `current-state-vector.json`: `race-in-order` (generator self-check) |
| 154 | F6 §5.3.2 announcement of an About and a profile entry, and §5.4.1 heads message | vector | `network-message-vector.json`: `announcement` (and `heads`; generator self-check) |
| 168 | F7 §5.5.1 audio and multi-block import CIDs | vector | `unixfs-vector.json`: `multi-block` (generator self-check; the audio CID is in `audio-pipeline-smoke.json`) |
| 176 | F12 §2.5 label record keys, entry hashes, and per-pair state | vector | `label-vector.json`: `label-state` (generator self-check) |

## Totals

| Source file | runner | vector | dropped | total |
|---|---|---|---|---|
| ac-chain.test.ts | 0 | 15 | 3 | 18 |
| announcement.test.ts | 3 | 1 | 5 | 9 |
| audio-pipeline.test.ts | 1 | 4 | 0 | 5 |
| capabilities.test.ts | 0 | 10 | 0 | 10 |
| content-cid.test.ts | 0 | 5 | 0 | 5 |
| content-processing.test.ts | 27 | 2 | 2 | 31 |
| data-model.test.ts | 7 | 21 | 1 | 29 |
| dedup.test.ts | 6 | 0 | 1 | 7 |
| degenerate-fingerprint.test.ts | 0 | 4 | 0 | 4 |
| heads-exchange.test.ts | 2 | 3 | 5 | 10 |
| http-api.test.ts | 5 | 0 | 0 | 5 |
| id-derivation.test.ts | 0 | 7 | 0 | 7 |
| identity-and-access.test.ts | 3 | 6 | 1 | 10 |
| identity-library.test.ts | 0 | 7 | 0 | 7 |
| label-vector.test.ts | 0 | 4 | 0 | 4 |
| library-structure.test.ts | 1 | 1 | 6 | 8 |
| merge-ordering.test.ts | 0 | 12 | 0 | 12 |
| network-protocol.test.ts | 3 | 4 | 4 | 11 |
| replication.test.ts | 4 | 1 | 7 | 12 |
| signing-vector.test.ts | 1 | 12 | 0 | 13 |
| size-bounds.test.ts | 1 | 3 | 1 | 5 |
| traversal-bounds.test.ts | 0 | 2 | 9 | 11 |
| vectors.test.ts | 0 | 11 | 0 | 11 |
| **all 23 files** | **64** | **135** | **45** | **244** |
