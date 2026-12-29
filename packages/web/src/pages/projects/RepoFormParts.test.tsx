// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ICredential } from '@atlas/shared';
import type { ConnectError } from '../../api/api.js';
import { ConnectErrorDetails, CredentialSelect } from './RepoFormParts.js';

function cred(overrides: Partial<ICredential> = {}): ICredential {
    return {
        id: 'cred-1',
        label: 'My PAT',
        host: 'github',
        kind: 'pat',
        username: 'me',
        token_encrypted: null,
        token_fingerprint: null,
        scope: 'repo',
        last_used_at: null,
        expires_at: null,
        app_id: null,
        has_app_private_key: false,
        app_installation_owner: null,
        app_installation_id: null,
        app_slug: null,
        ...overrides,
    } as ICredential;
}

const ALL_OK = { folder_exists: true, has_git: true, origin_matches: true, ls_remote_ok: true };

function connectError(overrides: Partial<ConnectError> = {}): ConnectError {
    return { ok: false, checks: ALL_OK, error_kind: 'missing_folder', ...overrides };
}

describe('CredentialSelect', () => {
    it('with no credentials, warns and offers "Add credential" which leaves for Settings', () => {
        const onManage = vi.fn();
        render(<CredentialSelect credentials={[]} value="" onChange={vi.fn()} onManage={onManage} />);
        expect(screen.getByText(/0 saved/)).toBeInTheDocument();
        expect(screen.getByText(/No credentials saved yet/)).toBeInTheDocument();
        expect(screen.queryByRole('combobox')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /add credential/i }));
        expect(onManage).toHaveBeenCalledTimes(1);
    });

    it('prompts to pick when the value matches no credential', () => {
        render(
            <CredentialSelect credentials={[cred()]} value="gone" onChange={vi.fn()} onManage={vi.fn()} />
        );
        expect(screen.getByRole('combobox', { name: 'Git credential' })).toHaveTextContent(
            'Pick a credential'
        );
    });

    it('shows the picked credential with its kind badge and reports a new pick', () => {
        const onChange = vi.fn();
        const creds = [
            cred(),
            cred({ id: 'cred-2', label: 'Bot', kind: 'github_app', scope: '' }),
        ];
        const { rerender } = render(
            <CredentialSelect credentials={creds} value="cred-1" onChange={onChange} onManage={vi.fn()} />
        );
        const combo = screen.getByRole('combobox', { name: 'Git credential' });
        expect(combo).toHaveTextContent('GitHub · My PAT');
        expect(combo).toHaveTextContent('PAT');

        fireEvent.mouseDown(combo);
        const list = screen.getByRole('listbox');
        // A blank scope falls back to "repo".
        expect(within(list).getAllByText(/github\.com · repo$/)).toHaveLength(2);
        fireEvent.click(within(list).getByText(/^GitHub · Bot · App/));
        expect(onChange).toHaveBeenCalledWith('cred-2');

        rerender(
            <CredentialSelect credentials={creds} value="cred-2" onChange={onChange} onManage={vi.fn()} />
        );
        expect(screen.getByRole('combobox', { name: 'Git credential' })).toHaveTextContent('App');
    });

    it('names a GitLab credential by its provider, with no GitHub host', () => {
        render(
            <CredentialSelect credentials={[cred({ host: 'gitlab', label: 'gl' })]} value="cred-1" onChange={vi.fn()} onManage={vi.fn()} />
        );
        const combo = screen.getByRole('combobox', { name: 'Git credential' });
        expect(combo).toHaveTextContent('GitLab · gl');
        fireEvent.mouseDown(combo);
        expect(within(screen.getByRole('listbox')).getByText('GitLab · gl · PAT · repo')).toBeInTheDocument();
    });
});

describe('ConnectErrorDetails', () => {
    const renderErr = (error: ConnectError) =>
        render(<ConnectErrorDetails error={error} folder="/ws/web" repoUrl="https://github.com/a/b" />);

    it('origin mismatch: headline, folder origin, HEAD and the matching suggestions', () => {
        renderErr(
            connectError({
                error_kind: 'origin_mismatch',
                checks: { ...ALL_OK, origin_matches: false },
                folder_origin: 'https://github.com/x/y',
                head_branch: 'main',
                head_sha: 'abc123',
            })
        );
        expect(screen.getByText('Remote URL mismatch')).toBeInTheDocument();
        expect(screen.getByText(/its origin points somewhere else/)).toBeInTheDocument();
        expect(screen.getByText('https://github.com/x/y')).toBeInTheDocument();
        expect(screen.getByText('main · abc123')).toBeInTheDocument();
        expect(screen.getByText('local remote points at https://github.com/x/y')).toBeInTheDocument();
        expect(screen.getByText('ls-remote OK')).toBeInTheDocument();
        expect(screen.getByText(/Update the entered URL/)).toBeInTheDocument();
    });

    it('auth failed: the credential suggestions and a failed ls-remote', () => {
        renderErr(
            connectError({ error_kind: 'auth_failed', checks: { ...ALL_OK, ls_remote_ok: false } })
        );
        expect(screen.getByText('Credential cannot reach remote')).toBeInTheDocument();
        expect(screen.getByText(/was rejected when we tried to ls-remote/)).toBeInTheDocument();
        expect(screen.getByText('ls-remote failed')).toBeInTheDocument();
        expect(screen.getByText('Update the PAT scope in Admin → Service credentials')).toBeInTheDocument();
        // No folder origin, no HEAD: dashes, and no origin detail line.
        expect(screen.getAllByText('—')).toHaveLength(2);
        expect(screen.queryByText(/local remote points at/)).toBeNull();
    });

    it('credential missing: falls back to the generic suggestions', () => {
        renderErr(connectError({ error_kind: 'credential_missing' }));
        expect(screen.getByText('Credential not found')).toBeInTheDocument();
        expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
        expect(screen.getByText('Verify the path still exists on disk')).toBeInTheDocument();
    });

    it('not git: the clone-fresh suggestion', () => {
        renderErr(connectError({ error_kind: 'not_git', checks: { ...ALL_OK, has_git: false } }));
        expect(screen.getByText('Folder is not a git repository')).toBeInTheDocument();
        expect(screen.getByText(/doesn't contain a .git directory/)).toBeInTheDocument();
        expect(screen.getByText('Or use Clone on the server instead')).toBeInTheDocument();
    });

    it('missing folder', () => {
        renderErr(connectError({ error_kind: 'missing_folder', checks: { ...ALL_OK, folder_exists: false } }));
        expect(screen.getByText('Folder does not exist')).toBeInTheDocument();
        expect(screen.getByText(/not accessible/)).toBeInTheDocument();
        expect(screen.getByText('Pick a different folder')).toBeInTheDocument();
    });

    it('already registered names the existing project, or a dash without one', () => {
        const { unmount } = renderErr(
            connectError({ error_kind: 'already_registered', existing_project: { id: 'p', name: 'Orion' } })
        );
        expect(screen.getByText('Folder already registered')).toBeInTheDocument();
        expect(screen.getByText('This folder is already registered as "Orion".')).toBeInTheDocument();
        expect(screen.getByText('Open the existing project from the list')).toBeInTheDocument();
        unmount();

        renderErr(connectError({ error_kind: 'already_registered', head_branch: 'main' }));
        expect(screen.getByText('This folder is already registered as "—".')).toBeInTheDocument();
    });
});
