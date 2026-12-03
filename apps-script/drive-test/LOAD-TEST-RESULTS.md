# Full HTTP guest load test — 3 December 2026

The initial run revealed a real coordination bottleneck: only 8/10 guests completed. Two exhausted their session-intent retries before sending any media. Drive ID allocation held the global journal lock, while publishing per-request session URLs also competed for it and could leave a reservation waiting for its preparation lease to expire.

The fix moves network ID allocation outside the shared lock and publishes session URLs to their already-reserved, stable journal rows without taking that global lock again. Reservation and registration remain locked, protecting immutable metadata and duplicate recovery. The lock acquisition budget is five seconds. Retried requests keep the same reserved original and preview IDs.

## Corrected results

Each guest independently called the HTTP API, uploaded a 10,422,879-byte original and a separate 305,614-byte JPEG display copy, verified both stored files and registered the photo. Guest metadata used bounded retries with jitter. No media bytes passed through Apps Script.

| Simultaneous guests | Registered and verified | Median | p95 | Slowest |
| --- | --- | --- | --- | --- |
| 10 | 10/10 | 31.9 s | 39.6 s | 40.9 s |
| 20 | 20/20 | 42.8 s | 62.1 s | 70.1 s |
| 40 | 40/40 | 61.7 s | 96.1 s | 129.1 s |

Median and p95 use interpolation between measured completion times. Early console/raw reports retained the lower order statistic; the audited summary recomputes conventional interpolated values from each guest's recorded duration.

All 70 corrected submissions had exact original and preview size/MD5 matches, private originals and unique registration rows. There were exactly 140 media requests: one original and one preview per guest. Replaying each completed client job caused no extra media request. Temporary `BUSY` metadata responses still occurred (20 in the 20-guest run and 107 in the 40-guest run); retries resolved them. The result demonstrates bounded burst handling, not a contention-free coordinator.

The owner audit counted 78 unique committed rows: 70 corrected-run submissions plus 8 completed baseline submissions. The baseline's two unfinished session intents remain as evidence; they never sent media. All test data was retained. A detailed checksum/privacy audit was saved privately in the isolated Drive folder.

## Isolation and shutdown

The test used a **new** standalone synthetic-only endpoint with separate `DL_` properties, a separate TEST spreadsheet and a separate TEST folder. It exposed no owner HTML/bootstrap, moderator/login routes, wall feed or arbitrary function dispatch. The fixed fixture hashes, 100-submission cap and 30-minute new-upload window were retained throughout. The initial endpoint version was 8; the corrected version was 9. No production deployment was changed.

After the tests, new uploads were disabled and access restored to **Only myself**. Anonymous GET redirected to Google sign-in and anonymous POST was refused. The earlier private app rehearsal and all three of its records were retained. Live camera, wall, moderation and QR assets still matched the original commit byte-for-byte, and main remained `2ff0185e585d51432514a01818f70331f461fb2b`.

The accompanying [load-summary.json](load-summary.json) contains audited timings/counts without guest keys, OAuth credentials or per-file upload session URLs. Raw reports, fixture/build scripts, the standalone test source and full load generator are retained in the local `weddingwall-drive-http-load-test` evidence directory next to this checkout.

This was one load-generator environment using synthetic JPEGs. It does not validate real phone decoding/capture, HEIC/RAW/video, browser cross-origin metadata requests from GitHub Pages, venue connectivity, sustained traffic, or the 8448-pixel LED laptop. Production remains on the legacy backend.
