# Direct uploads: production setup and rollback

**Current release:** the camera, moderation panel and wall select the separate **Wedding Wall - Direct Drive Production** backend. See [Drive production operations](apps-script/drive-production/README.md) for setup, limits and rollback. Photos retain unchanged private Drive originals with small public display copies; videos retain the existing Cloudinary route.

All 82 existing records were imported without changing the old backend or media. Live production checks passed a 10.4 MB original plus a 306 KB display copy, a short video, browser gallery upload, server moderator sign-in, approval, rejection and low-resolution wall display. Owner audit verified both photo originals and previews, confirmed private originals, and archived all three synthetic canaries while retaining their media. The shared photo transport also passed 10/20/40 simultaneous synthetic submissions; see [load results](apps-script/drive-test/LOAD-TEST-RESULTS.md). Real phones and venue Wi-Fi/laptop rehearsal remain necessary.

Rollback: set `mode: 'legacy'` in `backend-config.js` and publish that commit. The exact pre-cutover source remains on `codex/rollback-before-drive-20261203` at `2ff0185e585d51432514a01818f70331f461fb2b`. New submissions remain in the new backend; rollback does not copy them into the old spreadsheet. Keep both sets of resources.

The moderator passcode is in the owner's private Drive root file `PRIVATE-Wedding-Wall-Moderator-Access.txt`. Never commit it or a moderator session token. Only the guest upload capability is public in `backend-config.js`.

## Historical Cloudinary-only proposal (inactive)

The instructions below describe the retained, inactive `direct` adapter. They are not the current Drive deployment procedure.

## Create the separate production backend first

1. Create a NEW Google Apps Script project named `Wedding Wall - Direct Cloudinary Production`. Keep both existing projects and deployments. Paste `apps-script/Code.gs` into the new project and run `setupProductionBackend()` as its owner. Google authorization may require a manual consent step. This creates `Wedding-Wall-Cloudinary-Production`, with its own `photos` and `direct_requests_v3` sheets. New uploads start disabled.
2. In that project's Script Properties, configure:

   | Property | Value |
   |---|---|
   | `DIRECT_CLOUD_NAME` | Intended production Cloudinary cloud name |
   | `DIRECT_CLOUD_API_KEY` | Its API key |
   | `DIRECT_CLOUD_API_SECRET` | Its API secret, kept only in Script Properties |
   | `DIRECT_ADMIN_PASSCODE_HASH` | SHA-256 hex hash of the moderator passcode; choose privately |
   | `LEGACY_BACKEND_URL` | Current `/exec` URL from `backend-config.js` |

   Setup also creates `DIRECT_SPREADSHEET_ID`, `DIRECT_UPLOAD_KEY`, and `DIRECT_ENVIRONMENT=production`. Never put the Cloudinary secret, moderator passcode, or moderator session token in this repository. The upload key will be public in the camera configuration; it permits guest uploads and approved wall reads only. It cannot list pending photos, approve, edit captions, archive, or audit.
3. With uploads disabled, run `importLegacyPhotos()` repeatedly until it reports zero imported records. Each run imports at most 50 missing records, retaining IDs, names, messages, moderation statuses, and existing Drive/Cloudinary URLs. It neither copies nor deletes originals and does not modify the old backend. Review the new sheet against the old moderation list. If the old app is still accepting uploads, run import again immediately before cutover.
4. Deploy the NEW project as a Web App executing as its owner. Public guest access requires **Anyone** access. Configure credentials and moderation first, then deliberately enable guest access for this production project. Do not reuse the test deployment URL or its key. Deployment/access and credential setup have not been performed by this repository change.
5. Set `DIRECT_UPLOADS_ENABLED=true`. In `backend-config.js`, fill `direct.endpoint`, `direct.uploadKey` from `DIRECT_UPLOAD_KEY`, and `direct.cloudName`. The asset prefix must match `weddingwall-live-20261202`. Keep `mode: 'legacy'` until ready to test the new pages.

## Switch all three pages together

Set only `mode: 'direct'` and publish `backend-config.js`, `backend-api.js`, `direct-upload-client.js`, `camera.html`, `wall.html`, `moderate.html`, and the retained `camera-qr.png`. Use the repo's normal GitHub Pages deployment. Reload the pages so their backend settings agree.

Verify one real phone photo, a desktop batch, a failed registration followed by Retry, a short video, moderator sign-in, approval, caption editing, and wall display before inviting guests. Direct moderation checks the passcode on the server and uses a scoped session token in request bodies, with up to six hours in Google's cache; it may require an earlier sign-in if the cache evicts the session. The guest camera's existing invitation gate and the wall's existing display gate are retained.

Original bytes upload directly to Cloudinary with deterministic IDs and overwrite disabled. Apps Script receives metadata only. The wall uses a rendition limited to 1200 pixels per side, and moderation's Original link retains the original. Metadata requests use up to ten attempts, and media transfers up to six, with random backoff. Keep the page open until completion. Closing/reloading loses pending job state and can strand an uploaded asset before registration. Moderation's Archive action retains originals and prevents late retries from restoring archived entries.

## Rollback

Change `mode` back to `'legacy'` in `backend-config.js` and republish it. The previous endpoint and original legacy upload handler remain available; there is no automatic fallback that could duplicate an upload across backends. Reload camera, wall, and moderation pages. If a full source rollback is needed, revert this change through Git; the starting revision was `2ff0185`.

Run `disableProductionUploads()` in the NEW project to stop new direct upload intents. Existing open jobs whose original already uploaded can still finish registration. Keep the production sheet, request journal and Cloudinary assets intact.

Records submitted after cutover remain in the new spreadsheet; rolling code back does not copy those records into the old backend. They are retained, but the legacy wall will not show those newer records until a deliberate reverse import. Review/export them before any later data migration. The original legacy records and originals remain available throughout.

## Verification and limits

Run `node tests/check-backend.cjs`, `node tests/check-camera.cjs`, and `node tests/check-routing.cjs`. These verify backend roles, signing, duplicate recovery, bounded retries, preservation/import of existing records, both camera paths, and rollback routing with mocked services.

The separate TEST environment delivered 40/40 simultaneous synthetic 10.4 MB JPEGs after metadata retry corrections: median 1m 16s, p95 2m 27s, slowest 2m 58s. Sampled original bytes and moderation passed live checks. This production configuration, server moderation sessions, real phones/HEIC, video, venue Wi-Fi, and LED laptop performance still need their own rehearsal. Confirm the selected Cloudinary plan accepts your guests' file sizes and expected storage/bandwidth.

References: [Cloudinary direct uploads](https://cloudinary.com/documentation/client_side_uploading), [response verification](https://cloudinary.com/documentation/response_signatures), [Google cached sessions](https://developers.google.com/apps-script/reference/cache/cache).
