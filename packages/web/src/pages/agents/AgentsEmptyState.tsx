import { EmptyState } from '../../components/EmptyState.js';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton } from '@sspart/ui/button';

interface Props {
    onBrowse: () => void;
    /** Absent for members: "Create new" is hidden (POST /api/agents is org_admin). */
    onCreate?: () => void;
}

export function AgentsEmptyState({ onBrowse, onCreate }: Props) {
    return (
        <EmptyState
            variant="dashed"
            icon={
                <SspartIcon
                    name='bot'
                    size={32}
                    style={{
                        color: COLOR.text.secondary
                    }} />
            }
            title="No agents installed"
            description={
                <>
                    Install agents from the Marketplace. Each agent stays linked to its catalog
                    entry, so you&apos;ll see upgrades and can detach or reinstall any time.
                </>
            }
            // Two routes out, not one. Installing from the catalog is the common
            // path and stays primary, but an Owner who wants to author their own
            // agent had no in-flow affordance here at all — the header's "Add
            // Agent" is `display: none` below md, so on a phone this empty state
            // was the whole surface and it only offered the Marketplace.
            actions={
                <>
                    {onCreate && (
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            icon='plus'
                            onClick={onCreate}
                        >
                            Create new
                        </SspartButton>
                    )}
                    <SspartButton icon='store' onClick={onBrowse}>
                        Browse marketplace
                    </SspartButton>
                </>
            }
        />
    );
}
