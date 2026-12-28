import { withBootLock } from './boot-lock.js';
import { databaseUrl, migrateLatest, migrationList } from './migrate.js';

async function main(): Promise<void> {
    const action = process.argv[2] ?? 'latest';
    if (action === 'latest') {
        await withBootLock(databaseUrl(), () => migrateLatest(undefined, (line) => console.log(`[db] ${line}`)));
    } else if (action === 'status') {
        for (const m of await migrationList()) console.log(`${m.applied ? 'applied' : 'pending'}  ${m.name}`);
    } else {
        console.error(`Unknown action: ${action} (expected: latest | status)`);
        process.exit(2);
    }
}

void main().catch((err) => {
    console.error('[db] migration failed:', err);
    process.exit(1);
});
