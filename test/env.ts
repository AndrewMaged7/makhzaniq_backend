Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://wms:wms@localhost:5432/wms_test',
  JWT_SECRET: 'test-jwt-secret-0123456789-abcdefghijklmnop',
  APP_SECRET: 'test-app-secret-0123456789-abcdefghijklmnop',
  GLOBAL_RATE_LIMIT: '1000000',
  TRUST_PROXY_HOPS: '1',
  STORAGE_DIR: '/tmp/wms-test-storage',
  PAYMOB_SECRET_KEY: 'sk_test',
  PAYMOB_PUBLIC_KEY: 'pk_test',
  PAYMOB_HMAC_SECRET: 'test-hmac-secret',
  PAYMOB_INTEGRATION_IDS: '111',
});
