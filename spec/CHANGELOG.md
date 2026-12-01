# Record Protocol Specification — Changelog

## v2.3.0 — 2026-11-30

Minor version, new receive-side requirement and new vector cases, no API change, per task user:task/record/require-strict-record-signature-encoding.md. A v2.2 peer accepts entries a v2.3 peer rejects, so the two disagree on acceptance, as v2.2.0 peers did with v2.1.

- **One signature encoding (§3.4.4).** `entry.sig` MUST be lowercase hex of strict DER with `s` at most half the curve order. Writers MUST produce it, and receivers MUST treat any other encoding as failing verification. Before this, anyone relaying an entry could re-encode its signature as uppercase hex or as the high-S twin `(r, n - s)`, and so mint a second entry with a new hash and the same `next`, which adds a sibling head. The reference writers already produce this encoding. A scan of the canonical node's 900,859 stored entries found none in another encoding.
- **Verify sites cite §3.4.4.** §3.5.4 step 1 and the announcement trust rule (§5) now cite §3.4.4, beside §4.5.
- **F13 signature encodings.** `bad-signature-encoding` gains five rejected twins of valid signatures: uppercase hex, high S, a BER long-form length, a non-minimal integer and a negative integer. This supersedes the v2.2.3 note that held uppercase hex and high S out of the vectors.

## v2.2.4 — 2026-11-30

Toolchain pin and vector change, no protocol or API change, per task user:task/record-node/move-record-node-ingest-toolchain-off-ffmpeg-7-1-1.md.

- **Ingest toolchain (§6.1.5, §6.2.4).** The pinned toolchain moves from ffmpeg 7.1.1 and fpcalc 1.5.1 to ffmpeg 9.1 and fpcalc 1.6.2, which clear the critical ffmpeg CVEs and the FFmpeg 4.4.1 that fpcalc 1.5.1 bundles. A node on the old pins disagrees with one on the new pins about `content.hash` for some lossy containers, since ffmpeg 9.1 tag-strips mp3, ogg, opus and m4a to different bytes. Fingerprints, and so track ids, are unchanged on every input measured.
- **F7 vectors.** The chirp fixture is regenerated on ffmpeg 9.1, whose FLAC encoder writes 207468 bytes for the same flags. Its fingerprint and track id are unchanged. Its source hash, tag-stripped hash and audio CID move, and F10 and F13 cases that reuse the audio CID move with it.

## v2.2.3 — 2026-11-30

New vector cases, no protocol, API or node requirement change, per task user:task/record/improve-record-conformance-suite-quality.md.

- **F10 signatures (§3.5.4 step 1).** The reference verifier checks each entry's signature first. Six cases are rejected for their signature alone: an owner track PUT signed over other content, a capability widened after signing, a grantee write carrying another key's signature, a label write changed within its filter after signing, a delegated grant re-dated after signing, and a revocation carrying another entry's signature. Writes citing the widened capability or the re-dated grant are rejected as descendants. A write concurrent with the badly signed revocation stays accepted, since that revocation is never effective. F10 has 355 verdicts.
- **F13 signature encodings (§3.4.3, §3.4.4).** New case `bad-signature-encoding`: an owner entry whose signature is not hex, is in compact 64-byte form, is empty, or carries a trailing byte is rejected beside a valid control. Uppercase hex and high-S signatures stay out of the vectors until the spec rules on them.
- **F13 grantee runs.** `envelope-type-not-track`, `about-record-bad-shape` and `recordstore-del-type-not-track` gain runs under a capability granting k=2: every non-track envelope type, a malformed or version 1 About, and every non-track DEL is rejected, each beside a control the capability allows. An owner version 1 About envelope after a valid About merges with no effect, and the valid About stays current. `del-of-other-type` is removed, since `recordstore-del-type-not-track` covers it.
- **Mutation control.** `RECORD_FIXTURES_SKIP_SIGNATURE_CHECK=1` makes the F10 and F13 generators turn their signature check off and report which verdicts flip, without writing a vector.

## v2.2.2 — 2026-11-30

New node requirement and new vectors, no protocol or API change, per task user:task/record/build-record-conformance-suite.md. Chapter 8 is version 2.2.

- **Lock exit status (§8.4.6).** A node that cannot take its data-directory lock MUST exit with status 75. This is a new requirement, not a clarification: §8.4.6 previously required only a distinct error. The reference node already exits 75, and the desktop application relies on it to find an orphaned node.
- **Machine-readable vectors.** JSON files now exist for F5, F7's full pipeline, F9, F10 and F11, and a new fixture F13 carries receive-side entry acceptance: which entries a node accepts, holds inert or rejects, and the resulting current state. The spec text stays normative.
- **Conformance suite.** `conformance/` holds a black-box suite that runs any node binary against chapter 7, the §8.4 node contract and the token commands.

## v2.2.1 — 2026-11-18

Client guidance, no protocol, API, or vector change, per task user:task/record/add-client-timestamp-and-idempotency-to-record-listens.md. Chapter 8 is version 2.2.

- **Desktop listens (§8.9.1).** The application mints the key and capture time when a play crosses the listen threshold and sends both on every attempt. Unsent listens survive a restart, are kept per node, and are sent again after any failure that may pass, a refused token included, and dropped on any other answer, 400 among them.

## v2.2.0 — 2026-11-15

Minor version, additive protocol and API change with no vector change, per task user:task/record/add-client-timestamp-and-idempotency-to-record-listens.md. Every v2.1 listen entry stays valid and counts as before. Chapter 7 is version 2.1.0 and chapter 10 version 2.2.

- **Client listen key (§2.7).** A listen payload may carry `clientListenId`, a client-minted key. Within one listens library, listens that share it are one listen, the entry with the lowest entry hash compared as raw multihash bytes (§4.4.2). A key that does not match `^[A-Za-z0-9._:-]{1,128}$` is treated as absent. Receivers ignore a listen payload field §2.7 does not define and keep the signed bytes. A v2.1 peer already accepts a keyed listen, but counts each copy as a listen of its own.
- **Caller-supplied time (§6.5).** The writer uses the caller's `timestamp` when one is given, and SHOULD NOT append a listen whose key the identity's listens libraries already hold.
- **`POST /listens` (chapter 7).** Optional `listened_at_ms` and `client_listen_id`, the key requiring the time. The node returns 400 for a time more than 5 minutes ahead of its clock or more than 90 days behind it, and returns 200 with the current count, appending nothing, for a key it already holds. A client drops a listen that gets 400. A node implementing chapter 7 2.0.1 ignores both fields, so it dates a replay when it receives it and counts it again; a client that retries an unknown outcome needs a 2.1.0 node.
- **iOS listens (§10.6).** The application mints the key and capture time when a listen is captured and sends both on every attempt, so a replay is counted once and keeps the time it was heard. The §10.3.2 override reads accordingly.

## v2.1.1 — 2026-11-11

API documentation and client guidance correction, no protocol or vector change, per task user:task/record/stream-record-node-audio-range-reads.md. Chapter 7 is version 2.0.1 and chapter 10 version 2.1.1.

- **416 on `/audio/{cid}`.** Chapter 7 lists the 416 Range Not Satisfiable response, with `Content-Range: bytes */<size>`, that a node already sends for a range the blob cannot satisfy.
- **Range size on iOS (§10.5).** The 4 MiB minimum is kept as a latency suggestion. The rationale that a node may read the whole blob for each range request is dropped, since record-node reads only the blocks that cover a range.

## v2.1.0 — 2026-11-05

Client addition, no protocol, API, or vector change, per task user:task/record/improve-record-ios-connect-flow-and-milestone-2-ui.md. Chapter 8 is version 2.1 and chapter 10 version 2.1.

- **Connect URI (§8.7.9).** `record://connect?node_url=<url>&node_token=<token>` carries a node URL and an optional token, for a QR code or a link from another app. A link from outside the client is confirmed first, and the current connection stays until the new node answers. A node's token-management surface may print a token as this link.
- **Discovery on the local network (§8.7.10).** A node may advertise `_record-api._tcp` with TXT `node_url` and `peer_id`. A client refuses a discovered node whose `/settings` `peer_id` differs, and never sends a token to a discovered URL: such a node takes its token only from a connect URI, and a pasted token goes only to a typed URL.
- **iOS (§10.3.3).** Connecting offers scan, the local-network list, and a typed address, and Settings offers Change node.

## v2.0.0 — 2026-10-24

Major version, per task user:task/record/separate-record-labels-from-tracks.md. Labels become records of their own, the person gets a profile, and library names become opaque. v1 peers cannot connect to v2 peers, and every v1.0 and v1.1 compatibility rule is removed.

- **Label records (§2.5).** A label record sets and unsets `(track_id, label)` pairs inline in a signed PUT. Label state resolves per pair under §4.4.2, any recordstore or labels library may label any track id, held or not, and labels outlive a track's removal. Track envelopes carry no extras: envelope `tags` (§2.4.3) and the tags component of the §2.10 duplicate key are removed.
- **About (§2.6).** An inline record carrying only a library's name, keyed `sha256("about")`. Bio, location and avatar move to the profile.
- **Profile (§4.8.2).** A `profile` record in the identity library carries name, bio and avatar. Receivers ignore undefined profile fields and treat a later `v` as an unknown record, so the profile can grow without stalling replication. Avatar pinning moves to the profile (§4.6).
- **Labels library (§4.9).** A `labels` library type, one active per identity, created with it as `listens` is. It holds the person's own labels, takes no capabilities, and is never retired.
- **Rights (§3.5.6, §3.5.7, §3.5.9).** `library.write_label` authorises label records, with the filter checked per pair, so a grantee can add and remove the labels its filter covers. `library.append_tag` and its base-entry rule are removed. FilterSpec gains `prefix`.
- **Discriminators (§3.6.1).** A new recordstore takes 26 random base32 characters. `identity` is fixed, and `listens` and `labels` are initial discriminators. Existing addresses are kept.
- **Log type removed.** The Log payload (§2.5), the `"log"` DEL, and the §4.8.4 derivation of links from Log entries are removed: links live only in the identity library.
- **Version 1 history (§2.8.4).** A library keeps its history: an owner's version 1 Log or About envelope and Log DEL merge with no effect, so entries after them still merge. Links and names carry forward as `link` and About records.
- **Network (§5.2.1, §5.5.1).** A new swarm key and the rendezvous name `record-network-v2` (info hash `4ecac5c6…`). The key file's header names its format, not the protocol, so the key bytes are what change.
- **Announcement (§5.3.2).** `{ libraries: [{ address, about? }], profiles }` carries signed About and profile entries that a receiver verifies without a fetch, replacing `{ about, logs }` and the LoadedAboutEntry inline transform.
- **Chapter 7 (2.0.0).** `GET /tracks` and `GET /tags` take `label_libraries` apart from membership, defaulting to every own library plus the libraries in view. `TagCount.managed` marks labels held in a node-managed library. Label writes append one label record, accept unheld track ids, and default to the labels library. A write to an unheld id returns `TrackLabels { track_id, tags }`. New routes: `GET /libraries/{address}/labels`, `GET|PUT /identity/profile`, and `GET /libraries/{address}/profile`. About is name only, `POST /identity/libraries` takes a name and no discriminator, and `profile` joins the meta-log types. New events: `library:labels-changed`, and `label_entry_ids` on `library:entries-inert`.
- **Clients (chapters 8-10).** Labels default to the labels library, with `just me` and `shared` in a co-managed library. Membership and label scopes are separate. The profile names the person, and a discriminator is never shown as a name. Chapter 8 is version 2, chapter 9 version 1.4, and chapter 10 version 2.
- **Vectors.** F2 covers the track envelope and the inline About record. F6 is the new announcement. F8 adds the labels library and a random discriminator. F9 appends a profile record and uses a random discriminator. F10 covers label records, `write_label`, `prefix` and the labels library (345 verdicts). New F12 covers label state per pair.

## v1.2.12 — 2026-10-17

Client change, no protocol, API, or vector change. Import results move to the desktop application: §8.9.1 raises an OS notification for an import that finishes while its window is not in front, whichever client started it. Chapter 9 is version 1.3. The extension no longer follows imports, drops the `notifications` permission, and shows a context-menu request's outcome on its icon badge.

## v1.2.11 — 2026-10-17

Content-processing addition, no API or vector change. §6.4.2 step 5: a URL ingest whose downloaded file has no `title` or `artist` fills them from the first resolver record, never overriding the file's own tags. An `alt_title` is the title. Otherwise a `fulltitle` of the form `<artist> - <title>` splits into both, ahead of the record's `artist`, which is often the uploader's channel. Otherwise the `fulltitle` is the title. YouTube audio carries no tags, so URL imports were stored untitled.

Chapter 9 is version 1.2: §9.5.4 lets the extension follow a started import over the event stream and notify its result.

## v1.2.10 — 2026-10-17

Client correction, no protocol, API, or vector change. Chapter 9 is version 1.1, matched to the node it targets:

- **Import result.** `POST /import/url` answers 202 with an `import_id` once the URL resolves, and ingests in the background, so the popup reports that the import started instead of a track title and artist. A resolver refusal or failure is the request's 400 or 502.
- **Write target.** The options page chooses one of the identity's own recordstore libraries and every import names it, since a node with more than one refuses an import without one.
- **Origin.** The extension's requests carry its `chrome-extension://` origin, which a node admits only through `cors_origins`, so the extension needs a stable id (the Web Store id, or a manifest `key` when sideloaded).

## v1.2.9 — 2026-10-16

New client chapter, no protocol, API, or vector change. §10 specifies the iOS application by reference to §8's remote mode, and records where it departs from §8: no hibernation snapshot, listens at least once and dated by the node, and plain HTTP only to a local-network node. It also covers the touch and remote-command model, streaming playback with unplayable formats skipped, and background behaviour. Embedded mode and the phone's device key are left to a later revision. §8.1.2 and §8.2.2 point at §10.

## v1.2.8 — 2026-10-15

Fixture addition, no protocol, API, or vector change. The F0–F4, F6 and F8 generators also write their cases to `spec/fixtures/vectors/*.json`, and `gen-unixfs-vector.mjs` emits F7's multi-block UnixFS vector without the media toolchain, so implementations in other languages consume the vectors without porting them from the spec text.

## v1.2.7 — 2026-10-15

Authentication clarification, no protocol, endpoint, or vector change. Chapter 7 is version 1.8.1.

- **Token-management surface.** §8.7.3 defines the out-of-band surface it cites: issue with a label, shown once; list without the token; revoke by identifier, effective without a restart on REST and on open event streams. Tokens are opaque RFC 7230 token strings, stored only as a hash.
- **401 versus 503.** Only a missing or invalid token yields 401. A node that cannot read its token store answers 503, since a client clears its token on any 401.
- **Tokenless listeners.** Chapter 7 words the exemption on the trust boundary: a listener MAY skip tokens only when the transport authenticates every client that can reach it (loopback, or an authenticated tunnel such as SSH), and one reachable by unauthenticated clients, such as behind a reverse proxy, MUST require them. One node MAY serve both.

## v1.2.6 — 2026-10-15

API addition, no protocol or vector change. Chapter 7 is version 1.8.0, for labelling a large library without one request and one event per label per track:

- `PATCH /tracks/{id}/tags` adds, removes, or sets a track's envelope labels (§2.4.3). A change that leaves the labels equal as a set appends nothing.
- `POST /tags/batch` applies up to 200 such changes to one target library and answers with a status per item. The node appends them as one batch and sends one `library:index-updated` event for it, with no `track:added` per track.
- `POST /tracks` takes optional `tags`, so a track joins a library with its labels in one PUT.
- `GET /tracks` takes `tag_groups`: any label within a group, every group across groups.
- `GET /tags` takes `prefix`.

## v1.2.5 — 2026-10-09

Pinning change, no entry, API, or vector change. §4.6 item 6 now also covers the image blob named by the `avatar` of a library's current About entry, and §5.1, §5.4.3, and §5.4.6 name avatars beside artwork, so a peer that replicates a library keeps its avatar the way it keeps track artwork and still shows it while the owner is offline. §4.6.1 applies the replication policy to it as to artwork: `full` and `selective` fetch and pin it, `index_only` does not fetch it, and a `selective` filter, which reads a track view, does not decide it. A superseded avatar MAY be unpinned under the rule that releases a superseded track's artwork, and unlink releases it.

## v1.2.4 — 2026-10-09

API addition, no protocol or vector change. Chapter 7 is version 1.7.0: `POST /images` stores an uploaded image, so a client can set a library's `avatar` to an image of its own. The node imports and pins the blob as ingest does artwork, and answers 201 with its CID and sniffed type. It refuses a file over 16 MiB with 413 and one that does not sniff as `image/*` with 400, the limits `GET /images/{cid}` serves under.

## v1.2.3 — 2026-10-09

API addition, no protocol or vector change.

- **Chapter 7** is version 1.6.0: `HEAD` and `GET /images/{cid}` serve an artwork or avatar blob of at most 16 MiB that sniffs as `image/*`, and 404 any other blob. `GET /tracks` sorts by `bitrate` and `listen_count`.
- **Chapter 8.** §8.7.6 fetches artwork and avatars through `/images/{cid}`.

## v1.2.2 — 2026-10-09

Content-processing clarification and API addition, no protocol or vector change.

- **Decoded fields.** §6.3.2 derives `duration`, `numberOfSamples`, and `bitrate` from the decoded audio: the decoded duration, the decoded sample count per channel, and the blob's average bitrate `round(size × 8 / duration)`. A container's own figures can be several times off. A VBR MP3 without a VBR header reports its first frame's bitrate, and a deployed library held 239 entries whose container-estimated durations were 5 to 10 times too long.
- **Audio re-derivation.** New §6.4.4 recomputes those three fields from the audio blob an entry already names and, when any differs, appends a superseding PUT with only them changed. Re-deriving an entry a second time appends nothing.
- **Chapter 7** is version 1.5.0: `POST /tracks/{id}/rederive`.

## v1.2.1 — 2026-10-09

Erratum to §5.6 from a second review of the v1.2.0 modes, no vector or API change.

- **`relayed`** runs the content-network DHT in server mode, so peers find it by peer id at its circuit address; v1.2.0 had it a client, which left it unfindable. It drops LAN discovery and refuses LAN dials as well as public ones, dialing only its relay and circuit addresses through it, so a remote peer cannot steer it into its own network.
- **`masked`** discards private addresses the DHT returns, may run a circuit relay client without reservations so it can reach a relayed node, and passes hostnames to the SOCKS5 proxy unresolved.

## v1.2.0 — 2026-10-09

Minor version: network discovery, reachability and masking. No data-model, entry, or vector change; every v1.1 node interoperates with a v1.2 `public` node.

- **Mainline rendezvous.** §5.2.1 makes the BitTorrent mainline DHT the shared bootstrap service, on the info hash `sha1("record-network-v1")`. A node announces only a TCP port AutoNAT confirmed, UPnP mapped, or its operator configured as reachable, and otherwise only looks up; found addresses are dialed directly. Announcing makes a node's IP public, and the section says so.
- **Transports and NAT traversal.** §5.5.2 keeps TCP as the transport and forbids any transport that skips the pre-shared key protector, such as QUIC and WebRTC. A `public` node runs AutoNAT, UPnP, circuit relay v2 and DCUtR, and its relay server keeps the default limits so it coordinates hole punches rather than carrying content.
- **Network modes.** New §5.6 defines `public`, `masked` and `relayed`. A masked node dials every connection outbound through a Tor SOCKS5 proxy, listens on and advertises nothing, and bootstraps by dialing a public node through Tor; onion-service listening is not defined. A relayed node listens and advertises only a circuit address on one named relay and dials only that relay and LAN addresses. §5.6.4 sets the identify agent string to `record-node/<major>.<minor> (<mode>)`.
- **Chapter 7** is version 1.4.0: `Settings.network_mode`.
- **Chapter 8.** §8.3.5 adds a bundled-mode network privacy selector, Public or Masked through Tor. §8.2.6 bundles a Tor client the application runs only while masked. §8.4.2 passes the mode and the SOCKS5 address to the node and holds a masked node until Tor accepts connections. §8.2.5 notes that the update check stays direct.

## v1.1.4 — 2026-10-04

Client change, no protocol, API, or vector change. §8.2.4 no longer requires a Developer ID signature and notarization, because a Developer ID certificate puts the account holder's legal name into every copy of the app. A release build must still carry a code signature that seals the whole bundle, which an ad-hoc signature meets, and its install instructions must explain the first-launch approval macOS then asks for. §8.2.3 drops "signed and notarized" from the `.dmg`. Update integrity is unchanged: §8.10.10 already verifies every update against a pinned key.

## v1.1.3 — 2026-10-03

API addition, no protocol or vector change. Chapter 7 is version 1.3.0, with two fields record-app asked for. `Track.library_addresses` lists the libraries, among those a request covers, that hold a live PUT of the track; a list folds such a track into one item, so a client could not tell which libraries hold it. `Library.audio_size_bytes` totals the audio of the library's live tracks, for the §8.9.1 replication-policy storage estimate.

## v1.1.2 — 2026-10-03

API addition, no protocol or vector change. Chapter 7 is version 1.2.0. It adds `PATCH /tracks/{id}`, which corrects a track's audio metadata: the node writes a new content object for the same audio with `content.tags` changed and appends a superseding PUT of the same id. Before this, a label fix after ingest needed a delete and a re-import, which leaves a tombstone. Each given tag is set, `null` removes one, and `acoustid_fingerprint` cannot change. The audio, artwork, resolver records, and envelope labels are kept. §2.4.3 now says how a `content.tags` correction differs from relabelling.

## v1.1.1 — 2026-10-03

Erratum, no vector change.

- **Overview status.** `spec/1-overview.md` read "v1.1.0-draft" at the v1.1.0 release. It now reads v1.1.1.
- **record-node's own library name.** §3.6.1 and the chapter 7 `own_library_address` fallback said record-node names its v1.0 own recordstore library `library`. record-node names it `record`, so the fallback named a library record-node never creates. Both now say `record`. The §3.6.2 and §4.8.2 vectors keep the test library's discriminator `library`.
- **Resolver failures.** Chapter 7 had no response for a resolver failure on a URL the resolver accepts as input: a missing resolver binary, an unavailable format, an upstream 404, a timeout. Implementations answered 500. `/resolve` and `/import/url` now answer 502 with the new code `RESOLVER_FAILED`, and the error's new `resolver_code` field carries the resolver's own code. A URL the resolver refuses as input stays 400 `VALIDATION_ERROR`. Chapter 7 is version 1.1.1.

## v1.1.0 — 2026-10-03

Minor version, per task `user:task/record/record-protocol-v1-1-multi-library-and-capabilities.md`. Every v1.0 library, entry, address, and track id from a conforming writer stays valid. New entry kinds are additive, and §3.5.11 and §4.8.6 state what a v1.0 peer does with each. Two v1.0 vectors change status: the §6.1.5 sine source is replaced because its fingerprint is degenerate, and the §4.4.2 race set's inputs, which have empty `next` above clock 1, are ordering inputs only and would not pass the new clock check.

- **Clock verification.** §4.2 makes the append rule a receive-time MUST: `clock.time` is `max(next times) + 1`, or 1 with empty `next`. Every conforming v1.0 writer already produces this. It stops a writer forging a clock that wins every §4.4.2 comparison, or one that misorders revocations. A writer now cites a non-empty subset of at most 256 of its heads, preferring the highest clocks, so a grantee leaving more than 256 heads cannot lock the owner out under the §5.4.2 fan-out cap.
- **Multi-library per identity.** §3.6.1 names the manifest `name` the library discriminator and derives the address from the key, library type, and discriminator; a v1.0 single-key library already has that address. §3.6.2 derives the identity library address from the key alone. §4.8 defines the identity library, of the new type `identity`: `library`, `link`, and `pin` records, current state per type and key, owned-library verification, terminal retirement, and replication across the identity's devices. Pins key on the CIDv1 base32 form of the CID. New links go to the identity library; a v1.0 Log entry still links its address when the identity library has no `link` record for it. Malformed records of a defined type are rejected.
- **Capabilities.** §3.5.5 to §3.5.10 define capability and revocation records in recordstore libraries, GranteeSpec, the action vocabulary, FilterSpec (moved from §8.6.6), the `expires_at` condition, verification with delegation chains of up to 8, and revocation. A grant is checked against the actions and conditions above it; filters scope writes. Only the owner, or an identity that issued a capability or one above it, may revoke it. Revocation is not retroactive and is judged by causal order: an entry with a revocation that is effective within its causal past is rejected, and one concurrent with a revocation becomes inert. Whether a revocation is effective is decided only by the ordered effective-set procedure; one naming a capability in its own chain never is. Unknown types and fields fail closed; shape violations of defined types reject. `library.append_listen` and `library.revoke_capability` are reserved. §2.8.1 adds `capability_id` to PUT, and §4.4 and §4.5 skip inert entries. A v1.0 peer merges nothing past a library's first capability record, and one that first syncs afterwards may see the library empty (§3.5.11).
- **Replication policy and pins.** §4.6.1 makes `full`, `selective`, and `index_only` node-local per-library configuration over audio and artwork. A link recorded in the identity library defaults to `full`; a link carried over from a v1.0 Log entry defaults to `index_only`. §4.6.1 defines the track view a selective filter reads. §4.6.2 makes identity-library pins binding on every device of the identity. §5.4.6 bounds content fetches.
- **Track-id collisions.** §6.1.6 defines a degenerate fingerprint: empty, or one subfingerprint value filling at least 19 in 20 positions, as silence and steady tones produce. §6.4.1 rejects ingesting one, and refuses an ingest whose decoded duration (decoded samples over sample rate) differs by more than 30 seconds from the existing entry's stored duration. Existing ids are unchanged.
- **Forward compatibility.** §4.4.1 has a v1.1 receiver merge an owner-signed PUT of an unknown record type with no state effect, and §4.8.2 does the same for identity-library records.
- **Chapter 7** is version 1.1.0: `library_address` and `capability_id` on writes, own-library create and retire, capability issue, revoke, and list, held capabilities, identity-library read, replication policy, pins, `Library.heads`, bearer auth on REST and the `bearer.<token>` WebSocket subprotocol with the query-parameter token removed, and events for identity-library, capability, and inert-entry changes. A capability's `expired` status is advisory. `GET /identity` returns the public key in compressed form, so clients never call `/identity/export` to display it (§8.5.7 now forbids that outside an explicit export). `Library.connected` reports whether replication is running or paused.
- **Vectors.** F7's source is now a 10-second chirp, regenerated under the pinned toolchain. New: F8 address derivation, F9 identity-library entries, F10 capability verification with a reference verifier (327 cases, including head fan-out and interacting revocations), F11 degenerate fingerprints including the real silence fingerprint shared by 172 files of a deployed library.
- **Chapter 8** refers to the normative sections instead of restating them. §8.4.2 drops the `--loopback-only` flag: the bundled node's HTTP and WebSocket API MUST bind only to loopback under configuration the client pins, and the libp2p listener is excluded so the node can replicate. §8.4.6 moves the data-directory lock to the node: the node MUST hold an exclusive lock that the OS releases on process death, and the client relies on it rather than keeping its own lock file.

### Implementation notes

For record-node, when it adopts v1.1:

- `merge_entries` verifies a batch before inserting it. Under the §4.2 clock check, an entry whose parents arrive in the same batch needs them verified first, so the batch must be verified in topological order.
- `test/conformance/merge-ordering.test.ts` merges entries shaped like the §4.4.2 race set, with empty `next` and clock times above 1. They fail the clock check; the test needs real `next` chains.
- The node takes no data-directory lock. §8.4.6 requires one, taken before opening anything in the directory and released by the OS on process death, with a distinct error and exit when it is already held. record-app's own lock file can then go.
- `append_entry` cites every head. It must cite at most 256, the highest clocks first (§4.2), or a grantee leaving 257 heads makes every owner write fail with `size_exceeded`.

## v1.0.6 — 2026-10-03

Erratum, no vector change. §8.7.5 said the node's API spec defines an explicit CORS allowlist including known clients, and no chapter defined either. §8.7.5 now requires the node to refuse with 403 a request or WebSocket upgrade from an origin off its allowlist, and defines the known-client default allowlist, used when the operator configures none, as empty at v1. An operator-configured list, including an empty one, replaces the default, and the origin `null` is never allowed. A renderer-based client reaches the node from its main process, which sends no `Origin` (§8.10.7).

## v1.0.5 — 2026-10-02

Erratum, no vector change. The chapter 7 `ResolverEntry` schema, which declares itself the canonical §2.4.2 shape, named the duration field `duration_seconds` where §2.4.2 names it `duration`. The schema now uses `duration`. The flattened `Track` view keeps `duration_seconds`, since it is an API projection rather than the §2.4.2 object.

## v1.0.4 — 2026-10-02

Erratum, no vector change. §2.4.1 typed `content.hash` and `content.artwork` as `<CID>` while the published F2 vector stores `hash` as a base58btc string and §2.1 makes base58btc the CID encoding in entries. Both fields are now base58btc CID strings, which §5.5.1 and §6.2.4 restate as the stored form; readers still accept any valid CID string. §2.2.1 notes that the F2 `hash` is a placeholder, not a profile-conformant audio CID. F7 asserts the base58btc form, with base32 printed as an informative equivalent.

## v1.0.3 — 2026-10-02

Erratum. §2.10, §1.2, and §6.6 require `content.hash` to be stable across peers, while §2.1 and §6.2.4 left the audio CID to each peer's content-network import defaults, so two conformant peers could write different CIDs for byte-identical audio. §5.5.1 now pins the IPIP-499 `unixfs-v1-2025` import profile for audio blobs and artwork, forbids overriding its parameters, and requires readers to accept any valid CID, so legacy CIDv0 entries stay readable. §2.1, §4.6, §6.2.4, §6.6, and §1.2.4 now reference the profile. §6.2.4 drops its "anchored to the stripped bytes" paragraph and prints the fixture's audio CID and a multi-block vector. `/audio/{cid}` accepts CIDv0 as well as CIDv1. F7 asserts both CIDs and pins `ipfs-unixfs-importer`.

## v1.0.2 — 2026-10-02

Erratum. §4.1.1 called `next` and `refs` "IPLD link fields" while §3.4.1, §3.4.3, and §5.3.2 type them `string[]`; the two readings hash every non-root entry differently. They are plain base58btc strings, and §4.1.2 adds a child-entry vector with a non-empty `next`. §4.6 now states that AC chain objects 1-3 are a MUST pin, matching §3.5.1. The §6.1.5 test procedure passes `-algorithm 2` to fpcalc, as §6.1.2 requires.

## v1.0.1 — 2026-10-02

Erratum, no wire change. §4.4.2 listed `identity` among the signed-entry fields hashed for the current-state tiebreaker; signed entries carry no `identity` field (§3.4). The text now names `key` and `sig`.

## v1.0.0 — 2026-06-08

Finalized per task `user:task/record/finalize-record-protocol-v1-spec.md`.
