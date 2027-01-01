CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL,
    email text NOT NULL, email_verified boolean NOT NULL, username text NOT NULL,
    display_name text NOT NULL, avatar_url text NOT NULL DEFAULT '',
    UNIQUE (issuer, subject)
);
CREATE TABLE IF NOT EXISTS announcement_reads (
    user_id uuid NOT NULL REFERENCES users(id), provider text NOT NULL,
    announcement_id text NOT NULL, revision text NOT NULL, read_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, provider, announcement_id, revision)
);
CREATE TABLE IF NOT EXISTS sessions (
    id_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
    csrf text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL, token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz
);
ALTER TABLE personal_access_tokens ADD COLUMN IF NOT EXISTS setup_expires_at timestamptz;
ALTER TABLE personal_access_tokens ADD COLUMN IF NOT EXISTS setup_origin text;
CREATE INDEX IF NOT EXISTS personal_access_tokens_owner ON personal_access_tokens(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS mcp_clients (
    id uuid PRIMARY KEY, origin text NOT NULL, metadata jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_authorizations (
    id uuid PRIMARY KEY, origin text NOT NULL, client_id text NOT NULL, name text NOT NULL,
    browser_hash text NOT NULL, params jsonb NOT NULL, expires_at timestamptz NOT NULL,
    code_hash text UNIQUE, user_id uuid REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mcp_authorizations_expiry ON mcp_authorizations(expires_at);
CREATE TABLE IF NOT EXISTS mcp_grants (
    id uuid PRIMARY KEY, origin text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL, name text NOT NULL, scope text NOT NULL, access_hash text NOT NULL UNIQUE,
    refresh_hash text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
    access_expires_at timestamptz NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_grants_owner ON mcp_grants(user_id,origin);
CREATE TABLE IF NOT EXISTS mcp_used_refresh (
    token_hash text PRIMARY KEY, grant_id uuid NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS mcp_actions (
    id text PRIMARY KEY, origin text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    grant_id uuid REFERENCES mcp_grants(id) ON DELETE CASCADE, pat_id uuid REFERENCES personal_access_tokens(id) ON DELETE CASCADE,
    CHECK (num_nonnulls(grant_id,pat_id)=1), operation uuid NOT NULL, kind text NOT NULL,
    payload jsonb NOT NULL, expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
CREATE INDEX IF NOT EXISTS mcp_actions_expiry ON mcp_actions(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_pending_operation ON mcp_actions(origin, user_id, (coalesce(grant_id,pat_id)), operation) WHERE kind <> 'download';
CREATE TABLE IF NOT EXISTS login_flows (
    id_hash text PRIMARY KEY, state text NOT NULL, nonce text NOT NULL,
    verifier text NOT NULL, expires_at timestamptz NOT NULL
);
-- Existing unbound sessions/flows are rejected; users sign in again.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS origin text;
ALTER TABLE login_flows ADD COLUMN IF NOT EXISTS origin text;
ALTER TABLE login_flows ADD COLUMN IF NOT EXISTS return_to text;
ALTER TABLE login_flows ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE login_flows ADD COLUMN IF NOT EXISTS redirect_uri text;
ALTER TABLE login_flows ADD COLUMN IF NOT EXISTS issuer text;
CREATE TABLE IF NOT EXISTS login_returns (
    id_hash text PRIMARY KEY,
    origin text NOT NULL, return_to text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
    id uuid PRIMARY KEY, name text NOT NULL, capability text NOT NULL
        CHECK (capability IN ('image','text','video','audio')),
    models jsonb NOT NULL,
    enabled boolean NOT NULL DEFAULT true, is_default boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS channels_capability ON channels(capability);
ALTER TABLE channels ADD COLUMN IF NOT EXISTS image_types jsonb NOT NULL DEFAULT '{}';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS video_types jsonb NOT NULL DEFAULT '{}';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS video_presets jsonb NOT NULL DEFAULT '{}';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS model_descriptions jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS key_bindings (
    user_id uuid NOT NULL REFERENCES users(id), group_id text NOT NULL,
    tokenone_user_id text NOT NULL, key_id text NOT NULL,
    PRIMARY KEY (user_id, group_id)
);
CREATE TABLE IF NOT EXISTS documents (
    user_id uuid NOT NULL REFERENCES users(id), namespace text NOT NULL, key text NOT NULL,
    value jsonb, revision integer NOT NULL DEFAULT 1, deleted boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, namespace, key)
);
CREATE TABLE IF NOT EXISTS canvas_projects (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    nodes jsonb NOT NULL DEFAULT '[]', connections jsonb NOT NULL DEFAULT '[]',
    chat_sessions jsonb NOT NULL DEFAULT '[]', active_chat_id text,
    background_mode text NOT NULL DEFAULT 'lines' CHECK (background_mode IN ('lines','dots','blank')),
    show_image_info boolean NOT NULL DEFAULT false,
    viewport jsonb NOT NULL DEFAULT '{"x":0,"y":0,"k":1}',
    content_revision bigint NOT NULL DEFAULT 1,
    generation_revision bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS canvas_projects_owner ON canvas_projects(user_id, updated_at DESC) WHERE deleted_at IS NULL;
ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS generation_revision bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS canvas_project_commands (
    project_id uuid NOT NULL REFERENCES canvas_projects(id) ON DELETE CASCADE,
    operation_id text NOT NULL,
    base_revision bigint NOT NULL,
    base_generation_revision bigint NOT NULL DEFAULT 0,
    command jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, operation_id)
);
ALTER TABLE canvas_project_commands ADD COLUMN IF NOT EXISTS base_generation_revision bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS files (
    user_id uuid NOT NULL REFERENCES users(id), namespace text NOT NULL, key text NOT NULL,
    disk_id uuid NOT NULL UNIQUE, mime_type text NOT NULL, bytes bigint NOT NULL,
    digest text NOT NULL, delete_requested boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, namespace, key)
);
CREATE TABLE IF NOT EXISTS generation_tasks (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), channel_id uuid NOT NULL,
    group_id text NOT NULL, model text NOT NULL, capability text NOT NULL, path text NOT NULL,
    status text NOT NULL, upstream_id text, result jsonb, error text,
    canvas_project_id uuid REFERENCES canvas_projects(id) ON DELETE SET NULL,
    canvas_node_id text, canvas_output_index integer,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS generation_tasks_owner ON generation_tasks(user_id, created_at DESC);
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS hidden_from_works boolean NOT NULL DEFAULT false;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_project_id uuid REFERENCES canvas_projects(id) ON DELETE SET NULL;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_node_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_output_index integer;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_generation_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_output_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS canvas_attached boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_canvas_operation ON generation_tasks(user_id,canvas_project_id,canvas_generation_id) WHERE canvas_generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS generation_tasks_canvas ON generation_tasks(canvas_project_id, canvas_node_id);

-- v2 delegates group selection to Enhance; retain task and binding IDs without numeric conversion.
ALTER TABLE channels DROP COLUMN IF EXISTS group_id;
ALTER TABLE key_bindings ALTER COLUMN group_id TYPE text USING group_id::text;
ALTER TABLE generation_tasks ALTER COLUMN group_id TYPE text USING group_id::text;

-- Preserve old Enhance bindings and tasks in a separate namespace when upgrading.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='key_bindings' AND column_name='provider') THEN
        ALTER TABLE key_bindings ADD COLUMN provider text NOT NULL DEFAULT 'legacy-enhance';
        ALTER TABLE key_bindings ALTER COLUMN provider DROP DEFAULT;
        ALTER TABLE key_bindings DROP CONSTRAINT key_bindings_pkey;
        ALTER TABLE key_bindings ADD PRIMARY KEY (user_id, provider, group_id);
    END IF;
END $$;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'legacy-enhance';
ALTER TABLE generation_tasks ALTER COLUMN provider DROP DEFAULT;

-- Authorization secrets and editor recovery stay bound to the original login session.
CREATE TABLE IF NOT EXISTS reseller_authorizations (
    session_hash text PRIMARY KEY REFERENCES sessions(id_hash) ON DELETE CASCADE,
    state_hash text NOT NULL, verifier text, issuer text NOT NULL, subject text NOT NULL,
    provider text NOT NULL, credential_hash text NOT NULL, authorization_url text,
    return_to text NOT NULL, draft jsonb, expires_at timestamptz NOT NULL,
    consumed boolean NOT NULL DEFAULT false, result text
);

ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS request jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS hidden_from_history boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS prompt_source_caches (
    source_url text PRIMARY KEY, revision bigint NOT NULL DEFAULT 1, items jsonb NOT NULL DEFAULT '[]',
    last_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_success_at timestamptz, last_error text NOT NULL DEFAULT ''
);

ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS execution_token uuid;

ALTER TABLE canvas_project_commands ADD COLUMN IF NOT EXISTS inverse jsonb;
ALTER TABLE canvas_project_commands ADD COLUMN IF NOT EXISTS undone boolean NOT NULL DEFAULT false;

ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS upstream_result jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS upstream_error jsonb;

ALTER TABLE channels ADD COLUMN IF NOT EXISTS audio_types jsonb NOT NULL DEFAULT '{}';
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS submission_id uuid;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS creation_session_id uuid;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS creation_turn_id uuid;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS creation_slot integer;
CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_creation_slot ON generation_tasks(user_id,creation_session_id,creation_turn_id,creation_slot) WHERE creation_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_audio_submission ON generation_tasks(user_id,submission_id) WHERE capability='audio' AND submission_id IS NOT NULL;

-- Agent execution has one authority: these checkpoints and transaction receipts.
CREATE TABLE IF NOT EXISTS agent_threads (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
    project_id uuid NOT NULL REFERENCES canvas_projects(id) ON DELETE CASCADE,
    title text NOT NULL, active_run_id uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_threads_owner ON agent_threads(user_id,project_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS work_folders (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id uuid NOT NULL, parent_id uuid, title text NOT NULL, PRIMARY KEY(user_id,id),
    FOREIGN KEY(user_id,parent_id) REFERENCES work_folders(user_id,id)
);
CREATE TABLE IF NOT EXISTS work_locations (
    user_id uuid NOT NULL, work_id text NOT NULL, folder_id uuid NOT NULL, PRIMARY KEY(user_id,work_id),
    FOREIGN KEY(user_id,folder_id) REFERENCES work_folders(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS creation_sessions (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, id uuid NOT NULL,
    title text, thread_id uuid UNIQUE REFERENCES agent_threads(id) ON DELETE SET NULL,
    archived boolean NOT NULL DEFAULT false, PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS creation_handoffs (
    user_id uuid NOT NULL, session_id uuid NOT NULL, PRIMARY KEY(user_id,session_id),
    FOREIGN KEY(user_id,session_id) REFERENCES creation_sessions(user_id,id) ON DELETE CASCADE,
    thread_id uuid NOT NULL UNIQUE REFERENCES agent_threads(id) ON DELETE CASCADE,
    snapshot jsonb NOT NULL, delivered_sequence bigint NOT NULL DEFAULT 0, pending boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS agent_runs (
    id uuid PRIMARY KEY, thread_id uuid NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id), submission_id uuid NOT NULL,
    protocol_version integer NOT NULL, storage_version integer NOT NULL,
    input jsonb NOT NULL, model_config jsonb NOT NULL, context jsonb NOT NULL,
    skills jsonb NOT NULL DEFAULT '{}', status text NOT NULL CHECK(status IN ('queued','running','waiting_input','waiting_confirmation','waiting_tasks','completed','failed','cancelled','unknown')),
    execution_token uuid, wait jsonb, wait_version integer NOT NULL DEFAULT 0,
    revision bigint NOT NULL, generation_revision bigint NOT NULL, sources jsonb NOT NULL DEFAULT '{}',
    decision_count integer NOT NULL DEFAULT 0, token_count bigint NOT NULL DEFAULT 0,
    budget_start jsonb NOT NULL DEFAULT '{"decisions":0,"tokens":0}', excluded_tasks jsonb NOT NULL DEFAULT '[]', error text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(thread_id,submission_id)
);
CREATE INDEX IF NOT EXISTS agent_runs_queue ON agent_runs(created_at) WHERE status IN ('queued','running','waiting_tasks');
CREATE TABLE IF NOT EXISTS agent_steps (
    run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, step integer NOT NULL,
    item_id uuid NOT NULL UNIQUE, status text NOT NULL CHECK(status IN ('requesting','decided','finished','unknown')),
    request jsonb NOT NULL, decision jsonb, usage jsonb,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run_id,step)
);
ALTER TABLE agent_steps ADD COLUMN IF NOT EXISTS compact_before bigint;
ALTER TABLE agent_steps ADD COLUMN IF NOT EXISTS responded_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS completed_at timestamptz;
CREATE OR REPLACE FUNCTION record_task_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.completed_at := CASE WHEN NEW.status IN ('succeeded','failed') THEN clock_timestamp() END;
    RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER generation_task_completion BEFORE UPDATE OF status ON generation_tasks
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION record_task_completion();
CREATE TABLE IF NOT EXISTS agent_items (
    thread_id uuid NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    turn_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, item_id uuid PRIMARY KEY,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    role text NOT NULL, text text NOT NULL DEFAULT '', detail jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_items_history ON agent_items(thread_id,created_at,item_id);
-- Pi's original JSON text preserves argument ordering in provider request prefixes.
CREATE TABLE IF NOT EXISTS agent_pi_sessions (
    thread_id uuid PRIMARY KEY REFERENCES agent_threads(id) ON DELETE CASCADE,
    storage_version integer NOT NULL, signature text NOT NULL, system_prompt text NOT NULL DEFAULT ''
);
ALTER TABLE agent_pi_sessions ADD COLUMN IF NOT EXISTS tool_names text[];
CREATE TABLE IF NOT EXISTS agent_pi_entries (
    thread_id uuid NOT NULL REFERENCES agent_pi_sessions(thread_id) ON DELETE CASCADE,
    position integer NOT NULL, entry_id text NOT NULL,
    turn_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    body text NOT NULL, PRIMARY KEY(thread_id,position), UNIQUE(thread_id,entry_id)
);
CREATE TABLE IF NOT EXISTS agent_tool_receipts (
    run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, call_id text NOT NULL,
    name text NOT NULL, input jsonb NOT NULL, result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run_id,call_id)
);
ALTER TABLE agent_tool_receipts ADD COLUMN IF NOT EXISTS elapsed_ms integer;
CREATE TABLE IF NOT EXISTS agent_pi_inputs (
    id uuid PRIMARY KEY, thread_id uuid NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    turn_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, content text NOT NULL,
    sequence bigint GENERATED ALWAYS AS IDENTITY, delivered boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS agent_pi_pending (
    run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    call_id text NOT NULL, name text NOT NULL, input text NOT NULL, result text,
    PRIMARY KEY(run_id,call_id)
);
ALTER TABLE agent_pi_pending ADD COLUMN IF NOT EXISTS waiting_result jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS excluded_tasks jsonb NOT NULL DEFAULT '[]';
ALTER TABLE agent_items ADD COLUMN IF NOT EXISTS sequence bigint GENERATED ALWAYS AS IDENTITY;

-- Derived model-input checkpoints; original conversation and steps remain untouched.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS context_checkpoint jsonb NOT NULL DEFAULT '{"version":1,"offset":0,"summary":"","recovery":null}';
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS context_anchor integer NOT NULL DEFAULT 0;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS input_token_ratio double precision NOT NULL DEFAULT 1;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS pi_needs_compaction boolean NOT NULL DEFAULT false;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS pi_context_usage jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS pi_context_recovered boolean NOT NULL DEFAULT false;
ALTER TABLE agent_steps ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'decision' CHECK(kind IN ('decision','compaction'));

-- Creative progress and personal rules are independent of immutable run/message snapshots.
CREATE TABLE IF NOT EXISTS agent_creative_states (
    thread_id uuid PRIMARY KEY REFERENCES agent_threads(id) ON DELETE CASCADE,
    state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_skills (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
    title text NOT NULL, description text NOT NULL DEFAULT '', content text NOT NULL,
    files jsonb NOT NULL DEFAULT '{}', version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_skills_owner ON agent_skills(user_id,updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_ui_actions (
    id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id), client_id uuid NOT NULL, payload jsonb NOT NULL,
    acknowledged boolean NOT NULL DEFAULT false, error text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_ui_actions_pending ON agent_ui_actions(user_id,client_id,created_at) WHERE NOT acknowledged;

ALTER TABLE channels ADD COLUMN IF NOT EXISTS model_capabilities jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS agent_settings (
    id boolean PRIMARY KEY DEFAULT true CHECK(id), value jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS video_parameter_presets (
    id text PRIMARY KEY, label text NOT NULL, profile jsonb NOT NULL,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE channels ADD COLUMN IF NOT EXISTS image_presets jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS image_parameter_presets (
    id text PRIMARY KEY, label text NOT NULL, profile jsonb NOT NULL,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_data_migrations (
    id text PRIMARY KEY, backup jsonb NOT NULL,
    completed_at timestamptz NOT NULL DEFAULT now()
);

-- Public user operations retain their identity even when the work is hidden.
DROP INDEX IF EXISTS generation_tasks_integration_operation;
ALTER TABLE generation_tasks DROP COLUMN IF EXISTS integration_caller;
ALTER TABLE generation_tasks DROP COLUMN IF EXISTS integration_grant;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS integration_operation uuid;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS integration_request jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS integration_sent boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_user_operation ON generation_tasks(user_id,integration_operation) WHERE integration_operation IS NOT NULL;

ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS integration_config jsonb;
