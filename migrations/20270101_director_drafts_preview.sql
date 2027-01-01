-- DIRECTOR ↔ Neon | Preview branch only
-- Tested on Neon project CineAI-Lab, branch director-missing-piece-preview-20270101.
-- Existing tables remain intact. Do not execute against production without review.
CREATE TABLE IF NOT EXISTS cineai.director_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES cineai.projects(id) ON DELETE CASCADE,
 shot_code text NOT NULL,
 image_standard_id uuid NOT NULL REFERENCES cineai.image_standards(id),
 duration_ms integer NOT NULL CHECK(duration_ms BETWEEN 1000 AND 60000),
 movement text NOT NULL DEFAULT '',
 preserve_text text NOT NULL DEFAULT '',
 adapter_key text NOT NULL DEFAULT 'unassigned'
   CHECK(adapter_key IN ('unassigned','fal','runway','comfyui')),
 start_asset_id uuid NOT NULL,
 end_asset_id uuid,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ready')),
 revision_number integer NOT NULL DEFAULT 1 CHECK(revision_number > 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT director_drafts_shot_code_check
   CHECK(char_length(btrim(shot_code)) BETWEEN 1 AND 80),
 CONSTRAINT director_drafts_mov_len_check
   CHECK(char_length(movement)<=12000 AND char_length(preserve_text)<=12000),
 CONSTRAINT director_drafts_project_code_key UNIQUE(project_id,shot_code),
 CONSTRAINT director_drafts_start_asset_fkey
   FOREIGN KEY(start_asset_id,project_id)
   REFERENCES cineai.assets(id,project_id) ON DELETE RESTRICT,
 CONSTRAINT director_drafts_end_asset_fkey
   FOREIGN KEY(end_asset_id,project_id)
   REFERENCES cineai.assets(id,project_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS director_drafts_project_updated_idx
 ON cineai.director_drafts(project_id,updated_at DESC);
ALTER TABLE cineai.director_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cineai.director_drafts FROM PUBLIC;
