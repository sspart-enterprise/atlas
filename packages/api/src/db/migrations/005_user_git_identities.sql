-- ADR 0066: which of a runner's git identities a person's work uses, per project.
-- `project_id` NULL is their default. A NULL `identity` is the machine's own login;
-- a project with no row uses the default.
CREATE TABLE user_git_identities (
    -- `<user_id>:<project_id>`, or `<user_id>:` for the default: the config repo needs a primary key without NULLs.
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text REFERENCES projects(id) ON DELETE CASCADE,
    identity text
);

CREATE INDEX idx_user_git_identities_user ON user_git_identities (user_id);
CREATE INDEX idx_user_git_identities_project ON user_git_identities (project_id);
