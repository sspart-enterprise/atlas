import type { FastifyInstance } from 'fastify';
import { LicenseUploadSchema } from '@atlas/shared';
import { getLicenseStatus, installLicense, reloadLicenseEverywhere, usageReport } from '../services/license.js';
import { requireOrgAdmin, requireUser } from '../services/principal.js';

// Every user reads the licence status the banners need;
// only org admins see the detail, upload a licence (allowed even when
// read-only) or export the offline usage report.
export async function licenseRoutes(app: FastifyInstance) {
    app.get('/api/license', async (req, reply) => {
        const user = requireUser(req);
        return reply.send(await getLicenseStatus(user.org_role === 'admin'));
    });

    app.put('/api/admin/license', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        const { license } = LicenseUploadSchema.parse(req.body);
        await installLicense(license, { user_id: admin.id, ip: req.ip ?? null }, 'upload');
        await reloadLicenseEverywhere();
        return reply.send(await getLicenseStatus(true));
    });

    app.get('/api/admin/license/usage-report', async (req, reply) => {
        requireOrgAdmin(req);
        const day = new Date().toISOString().slice(0, 10);
        return reply
            .header('content-disposition', `attachment; filename="atlas-usage-${day}.json"`)
            .send(await usageReport());
    });
}
