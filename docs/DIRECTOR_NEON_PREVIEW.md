# DIRECTOR ↔ Neon: preview integration

**Status:** implementation committed to a draft PR. No production deployment. No video-generation calls.

## Existing Neon schema (verified 2027-01-01)

Project **CineAI-Lab** (`shy-credit-52533310`), target film `TMP` / **The Missing Piece**. Existing entities `cineai.projects`, `cineai.assets`, `cineai.asset_locations`, `cineai.shots`, `cineai.shot_assets`, `cineai.generation_recipes`, `cineai.execution_jobs` stay unchanged. Image standard `CINEAI_IMAGE_V1` is **PNG 3840×2160, 16:9, 30 fps, sRGB**.

A separate Neon branch named `director-missing-piece-preview-20270101` (`br-dry-morning-b2chpr3t`) has been created from the default branch. The additive table `cineai.director_drafts` has been created there using `migrations/20270101_director_drafts_preview.sql` (RLS enabled, public privileges revoked). A **private** storage bucket `cineai-director-private` has been created on the preview branch. The existing `cineai-media` bucket is `public_read` and MUST NOT be used for unreleased film images.

## Integration map

```text
Browser /director.html
  ├─ Local upload + preview; editable movement/preserve texts
  ├─ Bearer token (entered by user, kept only in tab memory)
  └─ /api/director (Vercel serverless, Preview only)
        ├─ GET  config / draft (scoped to project TMP)
        ├─ POST presign → short-lived signed upload URL
        ├─ POST save → validates PNG header/size, SQL transaction
        ├─ Neon private Object Storage: real image bytes
        └─ Neon Postgres: assets + asset_locations + director_drafts
```

Drafts are *not* executable engine jobs. No `execution_jobs` or `render_outputs` are written. A later explicit “Create recipe” action can translate a validated draft to `shots`, `shot_assets` and `generation_recipes`; no automatic transfer is implemented.

## Configure Preview (not production)

1. Obtain a connection string for the **new preview branch**, ideally for a dedicated **least-privilege app role**. Configure Vercel project Preview environment variables from `.env.director.example`. Do not reuse the production connection string or commit secrets.
2. In Neon console, create a storage credential with `storage:read` and `storage:write` permissions for the project. Set the preview branch Object Storage endpoint and region. No credential is embedded in the frontend.
3. Set `DIRECTOR_ACCESS_TOKEN` to an independent, random secret (≥32 characters) using the host's secret environment configuration. A single shared token is suitable only for this **private prototype**; multi-user production requires real authentication, per-user permissions and audit logging.
4. Install dependencies and regenerate the lockfile in a network-enabled build environment:
   ```bash
   npm install
   npm run build
   ```
   **Important:** `package-lock.json` is not yet regenerated. Run `npm install` and commit the new lockfile before merging or using `npm ci`.
5. Deploy **Preview only** after verifying the Vercel project actually points to this repository. Open `/director.html`, connect with the token and save a test plan.
6. Confirm that `/api/director?op=config` without a token returns 401, that media bytes only exist in the private preview bucket, and that no public-read URL is exposed.

The API explicitly denies requests when `VERCEL_ENV=production`.

## Notes on image format and safety

- In the local composer, JPEG and WebP may be previewed, but Neon storage only accepts master images that are PNG **3840×2160** (max **15 MiB** per image).
- The backend checks object size, Content-Type, metadata SHA-256 reference and the PNG IHDR dimensions before writing Postgres rows. SHA-256 is computed in the browser; it is **not** independently recalculated over the full stored media server-side. Treat this as a preview integrity check, not a fully independent forensic verification.
- Uploads use 5-minute signed PUT URLs; downloads use 2-minute signed GET URLs. A bearer-token holder can request upload URLs; apply rate limits and stronger authentication before opening access more broadly.
- Updating a saved plan uses an expected revision to prevent silent overwrites.
- If an S3 upload succeeds but SQL persistence fails, a temporary unreferenced object can remain in the private bucket. Define cleanup and retention policy before production use.
- Vercel and S3 credentials must be scoped to the preview environment and rotated if ever disclosed.

## Verification accomplished

- Read live schema and verified `TMP`, `CINEAI_IMAGE_V1`, source tables and FK domains.
- Created a separate Neon preview branch and private bucket.
- Applied an additive migration to preview; confirmed table exists with RLS enabled, and zero drafts initially.
- Checked source syntax for the composer, frontend integration and server API.

## Not verified yet

- Live browser-to-Neon transfer, frontend UX, role-restricted API runtime, Vercel route resolution, npm dependency build, and CORS from preview deployment. No credentials were provided or configured to launch a live end-to-end test.
