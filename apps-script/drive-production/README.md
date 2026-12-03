# Production Drive backend

Deploy `Code.gs` in the separate **Wedding Wall - Direct Drive Production** Apps Script project. Do not overwrite the original or TEST deployments.

Photos upload directly to Drive, with an unchanged original (up to 250 MiB) in a private originals folder and an independently verified JPEG display copy (longest side 1200 px, up to 2 MiB). The display copy is publicly readable for the wall. RAW/HEIC files still require browser decoding support to create that JPEG; unsupported formats must be exported to JPEG before upload.

Short videos retain the existing unsigned Cloudinary route (`dwp0nfaji`, `wedding_wall`, up to 100 MiB). Their original and thumbnail remain on that existing public CDN. The production server verifies the CDN host and stored video before adding a pending moderation record. Video CDN upload acknowledgement loss can leave an unregistered asset; registration retries reuse acknowledged assets and the submission ID.

Run `setupDriveProduction` once as owner after adding Drive API v3 (`Drive`). It creates a separate spreadsheet, two private folders, a guest upload capability, and a private moderator access file in Drive root. Uploads start disabled. Credentials never belong in this repository; only the guest capability is intended for the public camera configuration.

Run `checkDriveProductionOwner` to check moderator login, guest role restrictions, folder identities, and quota. Run `importLegacyPhotosIntoDriveProduction` repeatedly until its imported count is zero. Each run copies at most 50 missing records and preserves IDs, media URLs, captions and statuses. Existing media and the retained legacy backend are untouched. Imported IDs cannot be reused by new uploads.

Deploy the web app as the owner. Anonymous guest access requires **Anyone**. Enable uploads with `enableDriveProduction`, run synthetic photo and video canaries, verify moderation and wall rendering, then archive canaries with `finishDriveProductionCanary` (media remains retained).

After verification, configure `backend-config.js` with `mode: 'drive'`, the new deployment URL, its guest upload key, and `environment: 'production'`. The existing camera QR URL stays the same.

Rollback: the pre-cutover code is preserved remotely on `codex/rollback-before-drive-20261203` at `2ff0185e585d51432514a01818f70331f461fb2b`. Restore the legacy configuration through a reviewed Git commit to return the app to its retained original endpoint. New Drive submissions stay in the production spreadsheet and folders; they do not automatically appear in the old backend. Never delete either set of media during rollback. Run `disableDriveProduction` to refuse new intents while allowing existing verified submissions to finish.

Validation: `node tests/check-drive-production.cjs`, `node tests/check-drive-client.cjs`, `node tests/check-drive-session-lock.cjs`, `node tests/check-camera.cjs`, and `node tests/check-routing.cjs`. The 10/20/40-client load results in `../drive-test/LOAD-TEST-RESULTS.md` validate the shared photo transport; production-specific photo/video canaries are a separate deployment check.
