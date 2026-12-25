import { mockServiceEnvSchema, parseEnv } from '@gateforge/contracts';
import { createUserService } from './app.js';

const config = parseEnv(mockServiceEnvSchema, {
  ...process.env,
  SERVICE_PORT: process.env.USER_SERVICE_PORT ?? process.env.SERVICE_PORT ?? '4001',
  SERVICE_INSTANCE_ID:
    process.env.USER_SERVICE_INSTANCE_ID ?? process.env.SERVICE_INSTANCE_ID ?? 'user-service-1',
});

const app = createUserService({ instanceId: config.SERVICE_INSTANCE_ID });

const close = () => {
  app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once('SIGTERM', close);
process.once('SIGINT', close);

await app.listen({ host: config.SERVICE_HOST, port: config.SERVICE_PORT });
console.log(`user-service (${config.SERVICE_INSTANCE_ID}) listening on ${config.SERVICE_PORT}`);
