# Isolated Drive rehearsal — not a production backend

The repository's default is still `mode: 'legacy'`. The Drive client is gated by protocol 4, transport `drive-direct`, and an exact environment match. A production-configured client refuses this TEST service. Do not change the live backend configuration to the TEST URL.

The owner-only rehearsal uses the actual camera, wall and moderation pages with a test bridge through `google.script.run`. Original bytes and the separate JPEG display copy go directly to Drive using file-scoped resumable URLs with credentials omitted. Apps Script receives metadata, verifies both stored files, and registers the submission once. Only the verified display copy receives an anyone-with-link reader permission. Originals remain private to the Google account.

`shared.gs` and `drive.gs` are appended to the existing isolated upload-test project, alongside its retained test guards and Drive helpers. They are **not standalone**, and must never be pasted into the live project. The private test page renderer issues a moderator session to the signed-in deployment owner; this is test scaffolding and must not be exposed through an Anyone deployment. Production needs its own authenticated deployment and transport endpoints, excluding these owner/test helpers.

## Rehearsal result — 3 December 2026

Three generated JPEGs, approximately 9.9 MB each, passed through the camera gallery-selection handler, preview, named submission and success screen. Every original matched its original MD5 and size. Display copies were 1200 × 900, approximately 394 KB each (about 96% smaller).

The real moderation page successfully edited a caption, approved one submission, rejected another and archived the third. The wall loaded only the approved submission's display URL; all 30 repeated image tiles decoded at 1200 × 900. The edited caption reached the wall. Replaying a completed commit twice returned the same receipt, retaining three rows. A late commit for the archived submission was refused. Drive's permission records showed owner-only originals and public reader permissions on display copies. Originals remained intact after archive. Guest requests without an admin token were refused pending-list and moderation access.

New test uploads were disabled with `finishDriveGuestRehearsal()`. Test records, originals and display copies were retained. The owner-only deployment stays separate from the live endpoint. Older pinned deployment versions and source backups remain available.

The earlier protocol probe separately verified 40 concurrent 39.6 MB originals. A subsequent full HTTP test exercised 10, 20 and 40 independent simulated guests through session creation, original and preview upload, server verification and registration. After correcting journal-lock contention, all 70 completed. At 40 guests, median completion was 61.7 seconds, p95 96.1 seconds, and slowest 129.1 seconds. This used 10.4 MB synthetic originals from one load generator, not 40 physical phones or venue Wi-Fi. See [LOAD-TEST-RESULTS.md](LOAD-TEST-RESULTS.md).

## Checks

From the repository root:

```text
node tests/check-drive-client.cjs
node tests/check-drive-session-lock.cjs
node tests/check-camera.cjs
node tests/check-routing.cjs
node tests/check-backend.cjs
```

The Drive client check covers original-byte preservation, a separate preview, lost media acknowledgements, retrying registration without duplicating media, rejected stored files and TEST/production separation. The session-lock check verifies that Drive ID allocation and row-specific session publication avoid the shared lock while retries retain their file IDs. The other checks retain the legacy and previously prepared Cloudinary behavior.

## Rollback and remaining work

Nothing has been switched in production. Keep `backend-config.js` on `legacy`. The Drive changes live on `codex/direct-drive-staging`; the retained source baseline for this branch is `a79510c6380d3a67d2be6d4ad3d3bc6123971360`. The original live/main revision is `2ff0185e585d51432514a01818f70331f461fb2b`. Discarding or reverting the Drive commit leaves the original backend and wedding photos intact.

This rehearsal is photo-only. Real phones, HEIC/RAW decoding, video, original limits on memory-constrained devices, venue Wi-Fi and public GitHub Pages-origin browser requests still need validation. The HTTP load test validates independent session admission and 30–40 full concurrent registrations from one generator, with bounded retries; it is not a physical-phone or venue capacity guarantee. The current browser client keeps unfinished jobs in memory: keep its page open. It does not yet restore gallery jobs after a full reload. There is no automatic fallback to another backend.

The local build/evidence directory is `../weddingwall-direct-drive-test` relative to this checkout. It contains `build-guest-integration.py`, the preserved pre-integration source, compiled test bundles and raw camera/moderation/privacy audits. The script uses pinned esbuild 0.25.12 to compile inline template literals because Apps Script's HTML processing damaged URL strings in uncompiled templates. This packaging step is needed only for the owner-only Apps Script rehearsal, not the normal static host.
