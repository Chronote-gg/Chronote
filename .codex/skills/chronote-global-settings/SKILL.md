---
name: chronote-global-settings
description: Read or update Chronote global AppConfig settings such as the model used for each task. Use for operator-directed settings changes, model rollout or rollback, and eval-to-production handoff.
---

Open the intended Chronote portal with an existing signed-in super-admin session. Use [Sandbox](https://sandbox.chronote.gg/admin/config) for validation and production only for an explicitly requested live change. In the portal, go to **Admin configuration → Models** for the per-task choices.

1. Refresh and read the current values, sources and defaults for the requested roles. Use the displayed valid options. For a model experiment, run the [notes eval](../../../docs/notes-eval.md) with an explicit candidate, or use the transcription runner’s `--model` option. Eval candidates do not require changing AppConfig.
2. For an authorized change, edit just the requested values and select **Publish AppConfig**. **Reset** removes a pin so that role follows the shipped default. Publish replaces the full configuration document, so refresh before editing and avoid publishing over another operator’s edits.
3. Refresh after propagation and check the effective model and source. Verify on the relevant workload when requested and keep the previous choices for rollback. A successful publish alone does not verify which model made a request.

For authenticated tool clients the same existing operations are `config.global` and `config.publishGlobal`. Read the full explicit `appconfigValues` map immediately before writing, preserve other entries, and submit the complete resulting `values` map. Prefer the portal when a supported authenticated client is unavailable. Keep model changes out of server overrides and use the existing super-admin authorization.
