// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';

// SCIM wire input: unknown attributes are stripped, never refused.

/** Entra sends booleans as the strings "True" and "False". */
export const ScimBoolSchema = z.union([
    z.boolean(),
    z
        .string()
        .regex(/^(true|false)$/i)
        .transform((s) => s.toLowerCase() === 'true'),
]);

export const ScimUserSchema = z.object({
    userName: z.string().trim().min(1).max(320),
    externalId: z.string().max(200).nullish(),
    displayName: z.string().trim().max(200).nullish(),
    name: z
        .object({
            formatted: z.string().max(200).nullish(),
            givenName: z.string().max(100).nullish(),
            familyName: z.string().max(100).nullish(),
        })
        .partial()
        .nullish(),
    emails: z
        .array(
            z.object({
                value: z.string().max(320),
                type: z.string().max(50).nullish(),
                primary: ScimBoolSchema.nullish(),
            }),
        )
        .max(20)
        .nullish(),
    active: ScimBoolSchema.optional(),
});

export const ScimGroupSchema = z.object({
    displayName: z.string().trim().min(1).max(200),
    externalId: z.string().trim().min(1).max(200).nullish(),
    members: z.array(z.object({ value: z.string().min(1).max(100) })).max(10_000).nullish(),
});

export const ScimPatchSchema = z.object({
    Operations: z
        .array(
            z.object({
                op: z
                    .string()
                    .transform((s) => s.toLowerCase())
                    .pipe(z.enum(['add', 'remove', 'replace'])),
                path: z.string().max(500).optional(),
                value: z.unknown().optional(),
            }),
        )
        .min(1)
        .max(1000),
});
export type ScimPatchOp = z.infer<typeof ScimPatchSchema>['Operations'][number];
