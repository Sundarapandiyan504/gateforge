import { gatewayEnvSchema, parseEnv } from '@gateforge/contracts';

/**
 * Validate and load gateway runtime configuration from environment variables.
 * @param {Record<string, string | undefined>} [rawEnv]
 * @returns {import('@gateforge/contracts').GatewayEnv}
 */
export function loadGatewayConfig(rawEnv = process.env) {
  return parseEnv(gatewayEnvSchema, rawEnv);
}
