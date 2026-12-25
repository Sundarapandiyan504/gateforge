import { mockServiceEnvSchema, parseEnv } from '@gateforge/contracts';
import { createPaymentMockService } from './app.js';

const config = parseEnv(mockServiceEnvSchema, {
  ...process.env,
  SERVICE_PORT: process.env.PAYMENT_MOCK_SERVICE_PORT ?? process.env.SERVICE_PORT ?? '4003',
  SERVICE_INSTANCE_ID:
    process.env.PAYMENT_MOCK_SERVICE_INSTANCE_ID ??
    process.env.SERVICE_INSTANCE_ID ??
    'payment-mock-1',
});

const app = createPaymentMockService({ instanceId: config.SERVICE_INSTANCE_ID });

const close = () => {
  app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once('SIGTERM', close);
process.once('SIGINT', close);

await app.listen({ host: config.SERVICE_HOST, port: config.SERVICE_PORT });
console.log(
  `payment-mock-service (${config.SERVICE_INSTANCE_ID}) listening on ${config.SERVICE_PORT}`,
);
