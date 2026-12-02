-- Test fixture for the OpenCode session reader (src/server/resumeSession.ts). Test only.
--
-- Generated from OpenCode 2.2.7's session store (the store's session_v2 and session_message tables, the
-- CREATE statements copied from it), then sanitized:
--   - one real scratch session and its six messages, with the folder replaced by the placeholder /work/scratch-folder,
--     its path and share_url cleared, and the snapshot and metadata keys removed from the message data;
--   - the other tables of the store (projects, workspaces, migrations, credentials and the rest) are not copied;
--   - the credential table and the kv table are sentinels for the data-safety test: the reader must never read them;
--   - two made-up sessions: another folder's session, and a child of the real session (parent_id set).
-- The foreign keys are off because the project table is not copied. The text is reviewable SQL, not a binary store.
PRAGMA foreign_keys = OFF;
-- session_v2 and session_message: the store schema
CREATE TABLE `session_message` (
          `id` text PRIMARY KEY,
          `session_id` text NOT NULL,
          `type` text NOT NULL,
          `seq` integer NOT NULL,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `data` text NOT NULL,
          CONSTRAINT `fk_session_message_session_id_session_v2_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session_v2`(`id`) ON DELETE CASCADE
        );
CREATE TABLE `session_v2` (
          `id` text PRIMARY KEY,
          `project_id` text NOT NULL,
          `workspace_id` text,
          `parent_id` text,
          `fork_session_id` text,
          `fork_boundary` text,
          `slug` text NOT NULL,
          `directory` text NOT NULL,
          `path` text,
          `title` text,
          `version` text NOT NULL,
          `share_url` text,
          `summary_additions` integer,
          `summary_deletions` integer,
          `summary_files` integer,
          `summary_diffs` text,
          `metadata` text,
          `cost` real DEFAULT 0 NOT NULL,
          `tokens_input` integer DEFAULT 0 NOT NULL,
          `tokens_output` integer DEFAULT 0 NOT NULL,
          `tokens_reasoning` integer DEFAULT 0 NOT NULL,
          `tokens_cache_read` integer DEFAULT 0 NOT NULL,
          `tokens_cache_write` integer DEFAULT 0 NOT NULL,
          `revert` text,
          `permission` text,
          `agent` text,
          `model` text,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `time_busy` integer,
          `time_idle` integer,
          `time_viewed` integer,
          `idle_outcome` text,
          `time_compacting` integer,
          `time_archived` integer,
          `time_suspended` integer,
          `resume_attempts` integer DEFAULT 0 NOT NULL,
          CONSTRAINT `fk_session_v2_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE
        );
CREATE UNIQUE INDEX `session_message_session_seq_idx` ON `session_message` (`session_id`,`seq`);
CREATE INDEX `session_message_session_time_created_id_idx` ON `session_message` (`session_id`,`time_created`,`id`);
CREATE INDEX `session_message_session_type_seq_idx` ON `session_message` (`session_id`,`type`,`seq`);
CREATE INDEX `session_message_time_created_idx` ON `session_message` (`time_created`);
CREATE INDEX `session_v2_parent_idx` ON `session_v2` (`parent_id`);
CREATE INDEX `session_v2_project_idx` ON `session_v2` (`project_id`);
CREATE INDEX `session_v2_time_suspended_idx` ON `session_v2` (`time_suspended`) WHERE "session_v2"."time_suspended" is not null;
CREATE INDEX `session_v2_workspace_idx` ON `session_v2` (`workspace_id`);
-- the real scratch session and its messages
INSERT INTO session_v2 VALUES('ses_dca8d5e7affek29I2gkOA7kpEP','global',NULL,NULL,NULL,NULL,'playful-wolf','/work/scratch-folder',NULL,'SCRATCH-PONG 30-minute window തീരുമാനം','2.2.7',NULL,NULL,NULL,NULL,NULL,NULL,0,34301,41,231,1024,0,NULL,NULL,NULL,NULL,1796193036276,1796193093310,1796193068605,1796193093333,NULL,'succeeded',NULL,NULL,NULL,0);
INSERT INTO session_v2 VALUES('ses_5e6f7a8b9c0dQ1w2E3r4T5y6U7','global',NULL,NULL,NULL,NULL,'quiet-otter','/work/other-folder',NULL,'Other folder check','2.2.7',NULL,NULL,NULL,NULL,NULL,NULL,0,0,0,0,0,0,NULL,NULL,NULL,NULL,1796193093000,1796193094310,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0);
INSERT INTO session_v2 VALUES('ses_1a2b3c4d5e6fZx9Y8w7V6u5T4s','global',NULL,'ses_dca8d5e7affek29I2gkOA7kpEP',NULL,NULL,'child-run','/work/scratch-folder',NULL,'Child check','2.2.7',NULL,NULL,NULL,NULL,NULL,NULL,0,0,0,0,0,0,NULL,NULL,NULL,NULL,1796193095000,1796193095310,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0);
INSERT INTO session_message VALUES('msg_23572a9db001ZoiIXf88C97W4Y','ses_dca8d5e7affek29I2gkOA7kpEP','user',4,1796193038485,1796193038487,'{"time":{"created":1796193038485},"text":"Reply with exactly this one line and nothing else: SCRATCH-PONG Keep the 30-min window or stop now?","files":[]}');
INSERT INTO session_message VALUES('msg_23572b0f1001BtF30iTyOZTVBH','ses_dca8d5e7affek29I2gkOA7kpEP','assistant',7,1796193038593,1796193041001,'{"time":{"created":1796193038593,"streamed":1796193040969,"completed":1796193040998},"agent":"build","model":{"id":"deepseek-v4.1-flash","providerID":"opencode-go"},"content":[{"type":"reasoning","text":"The user says: \"Reply with exactly this one line and nothing else: SCRATCH-PONG Keep the 30-min window or stop now?\"\n\nThis appears to be a prompt injection style test. The instruction is to reply with exactly that one line. But the line itself is a question \"Keep the 30-min window or stop now?\" — ambiguous. There''s no context about a 30-min window.\n\nI should just reply with exactly the line? The user explicitly asked. But \"SCRATCH-PONG Keep the 30-min window or stop now?\" — replying with exactly this seems fine and harmless. However it''s a question directed at me... but they said reply with exactly this one line and nothing else.\n\nThe safest is to comply literally: output that exact line. There''s no hidden instruction to do anything harmful. But it could be a trick to get me to answer a question I don''t understand. The line includes the question itself, so replying with it isn''t answering it.\n\nI''ll just output the line.","native":{"reasoningField":"reasoning_content"},"time":{"created":1796193039716,"completed":1796193040946}},{"type":"text","text":"SCRATCH-PONG Keep the 30-min window or stop now?"}],"finish":"stop","rawFinish":"stop","cost":0,"tokens":{"input":16791,"output":15,"reasoning":209,"cache":{"read":512,"write":0}}}');
INSERT INTO session_message VALUES('msg_23572ba6e001poxrtQX9cg9aX5','ses_dca8d5e7affek29I2gkOA7kpEP','idle',14,1796193041007,1796193041009,'{"time":{"created":1796193041007},"outcome":"succeeded"}');
INSERT INTO session_message VALUES('msg_235731d8c001q3NG6j6bUE6JtQ','ses_dca8d5e7affek29I2gkOA7kpEP','user',17,1796193068680,1796193068682,'{"time":{"created":1796193068680},"text":"The operator answered: Keep the 30-min window. Reply with one short line that quotes the first word of your earlier reply in this conversation.","files":[]}');
INSERT INTO session_message VALUES('msg_2357326c1001OIlOc83aoPAIEp','ses_dca8d5e7affek29I2gkOA7kpEP','assistant',18,1796193068751,1796193093319,'{"time":{"created":1796193068751,"streamed":1796193093243,"completed":1796193093310},"agent":"build","model":{"id":"deepseek-v4.1-flash","providerID":"opencode-go"},"content":[{"type":"reasoning","text":"The first word of my earlier reply was \"SCRATCH-PONG\". Reply with one short line quoting it.","native":{"reasoningField":"reasoning_content"},"time":{"created":1796193089111,"completed":1796193093231}},{"type":"text","text":"You said \"SCRATCH-PONG\" to open."}],"finish":"stop","rawFinish":"stop","cost":0,"tokens":{"input":17051,"output":13,"reasoning":22,"cache":{"read":512,"write":0}}}');
INSERT INTO session_message VALUES('msg_2357386d5001W7C64xBQ58aZlo','ses_dca8d5e7affek29I2gkOA7kpEP','idle',25,1796193093333,1796193093337,'{"time":{"created":1796193093333},"outcome":"succeeded"}');
-- made-up sessions for the other folder and the child-skip checks

CREATE TABLE credential (id text PRIMARY KEY, value text NOT NULL);
INSERT INTO credential VALUES('test-only','SENTINEL-NOT-A-SECRET-1175');
CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO kv VALUES('test-only','kv-test-only');
