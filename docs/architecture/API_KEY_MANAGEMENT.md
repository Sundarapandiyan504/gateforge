# GateForge — API Key Management & Caching Model

Last updated: 2026-12-25

- **Durable store**: `createPostgresApiKeyStore(db)` (`packages/database/src/api-key-store.js`) implements `@gateforge/authentication`'s `ApiKeyStore` contract using parameterized Kysely queries.
- **Secret handling**: only keyed HMAC-SHA256 digests (`key_hash_hex`) are stored. Raw API keys are returned **only once** at `POST /v1/api-keys` and `POST /v1/api-keys/:id/rotate`, never in list/get/audit/error responses.
- **Rotation**: immediately marks the previous key revoked (`revoked_at`, `rotated_to_key_id`) and issues a new secret.
- **Caching & revocation**: gateway replicas do **not** query PostgreSQL directly. Local TTL caching (`30s` default) bounds revocation staleness; distributed Redis Pub/Sub invalidation arrives in Phase 8.
