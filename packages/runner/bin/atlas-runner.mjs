#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The runner ships as TypeScript run through tsx, like the API (
// `curl` then `npm i -g ./atlas-runner.tgz` needs only Node).
import { register } from 'tsx/esm/api';

register();
await import('../src/cli.ts');
