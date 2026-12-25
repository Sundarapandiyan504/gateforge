import { sql } from 'kysely';

/**
 * PostgreSQL-backed implementation of the @gateforge/authentication ApiKeyStore contract.
 * Uses parameterized Kysely queries and stores only HMAC-SHA256 digests (never raw secrets).
 */

/**
 * @param {import('kysely').Selectable<import('./types.js').ApiKeysTable>} row
 */
function mapRow(row) {
  return {
    keyId: row.key_id,
    keyPrefix: row.key_prefix,
    keyHashHex: row.key_hash_hex.trim(),
    tenantId: row.tenant_id,
    principalId: row.principal_id,
    roles: Array.isArray(row.roles_jsonb) ? row.roles_jsonb : [],
    scopes: Array.isArray(row.scopes_jsonb) ? row.scopes_jsonb : [],
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    rotatedToKeyId: row.rotated_to_key_id ?? null,
  };
}

/**
 * Create a durable PostgreSQL-backed ApiKeyStore.
 * @param {import('kysely').Kysely<import('./types.js').GateForgeDatabase>} db
 */
export function createPostgresApiKeyStore(db) {
  return {
    /**
     * @param {{
     *   keyId: string,
     *   keyPrefix: string,
     *   keyHashHex: string,
     *   tenantId: string,
     *   principalId: string,
     *   roles: string[],
     *   scopes: string[],
     *   expiresAt: string | null,
     *   revokedAt: string | null,
     *   createdAt: string,
     *   rotatedToKeyId: string | null,
     * }} record
     */
    async insert(record) {
      await db
        .insertInto('api_keys')
        .values({
          key_id: record.keyId,
          key_prefix: record.keyPrefix,
          key_hash_hex: record.keyHashHex,
          tenant_id: record.tenantId,
          principal_id: record.principalId,
          // Serialize JS arrays explicitly as jsonb so node-postgres does not emit PG array literals.
          roles_jsonb: sql`${JSON.stringify(record.roles)}::jsonb`,
          scopes_jsonb: sql`${JSON.stringify(record.scopes)}::jsonb`,
          expires_at: record.expiresAt ? new Date(record.expiresAt) : null,
          revoked_at: record.revokedAt ? new Date(record.revokedAt) : null,
          rotated_to_key_id: record.rotatedToKeyId,
          created_at: new Date(record.createdAt),
        })
        .execute();
    },

    /**
     * @param {string} keyId
     */
    async findByKeyId(keyId) {
      const row = await db
        .selectFrom('api_keys')
        .selectAll()
        .where('key_id', '=', keyId)
        .executeTakeFirst();
      return row ? mapRow(row) : null;
    },

    /**
     * @param {string} tenantId
     */
    async listByTenant(tenantId) {
      const rows = await db
        .selectFrom('api_keys')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .orderBy('created_at', 'desc')
        .execute();
      return rows.map(mapRow);
    },

    /**
     * @param {string} keyId
     * @param {{ revokedAt?: string | null, rotatedToKeyId?: string | null }} patch
     */
    async update(keyId, patch) {
      /** @type {import('kysely').Updateable<import('./types.js').ApiKeysTable>} */
      const values = {};
      if ('revokedAt' in patch) {
        values.revoked_at = patch.revokedAt ? new Date(patch.revokedAt) : null;
      }
      if ('rotatedToKeyId' in patch) {
        values.rotated_to_key_id = patch.rotatedToKeyId ?? null;
      }
      if (Object.keys(values).length === 0) {
        return;
      }
      await db.updateTable('api_keys').set(values).where('key_id', '=', keyId).execute();
    },
  };
}
