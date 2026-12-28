-- Some Copilot plans refuse every named model and run only with `--model auto`,
-- which lets Copilot pick. Without this row no agent can select it.
INSERT INTO cli_models (id, cli, model_name, note, sort_order)
VALUES ('seed-copilot-auto', 'copilot', 'auto', 'Copilot picks the model. Works on every plan; ignores reasoning effort.', 0)
ON CONFLICT (cli, model_name) DO NOTHING;
