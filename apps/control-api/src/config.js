import { controlApiEnvSchema, parseEnv } from '@gateforge/contracts';

/**
 * Validate and load control-plane runtime configuration from environment variables.
 * @param {Record<string, string | undefined>} [rawEnv]
 * @returns {import('@gateforge/contracts').ControlApiEnv}
 */
export function loadControlApiConfig(rawEnv = process.env) {
  return parseEnv(controlApiEnvSchema, rawEnv);
}
