import type { IProjectRepo } from '@atlas/shared';
import { SspartMultiSelect } from '@sspart/ui/inputs';

interface Props {
    repos: IProjectRepo[];
    /** Ordered: each newly picked id is appended, so order = pick order. */
    value: string[];
    onChange: (ids: string[]) => void;
}

/** ADR 0017 — picks the repos a Task works on (New Task form, Task Details rail). */
export function RepoSelect({ repos, value, onChange }: Props) {
    return (
        <SspartMultiSelect
            aria-label="Repos"
            value={value}
            // A Task always works on at least one repo.
            onChange={(ids) => ids.length > 0 && onChange(ids)}
            options={repos.map((r) => ({ value: r.id, label: r.name }))}
            maxChips={Infinity}
            hint="First repo holds specs and other Task-wide files."
        />
    );
}
