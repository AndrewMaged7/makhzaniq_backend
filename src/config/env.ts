import { readFileSync } from 'node:fs';

/** Fail fast: the process must not start with a weak or incomplete configuration. */
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

function secret(name: string): string {
  const v = required(name);
  if (v.length < 32 || /change.?me/i.test(v)) throw new Error(`${name} must be a random string of 32+ characters`);
  return v;
}

/** The Firebase service account key, given as a file path or as the JSON itself. */
function firebase() {
  const v = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!v) return null;
  try {
    const k = JSON.parse(v.startsWith('{') ? v : readFileSync(v, 'utf8'));
    if (!k.project_id || !k.client_email || !k.private_key) throw new Error();
    return { projectId: String(k.project_id), clientEmail: String(k.client_email), privateKey: String(k.private_key) };
  } catch {
    // The parser's own message could quote the key.
    throw new Error('FIREBASE_SERVICE_ACCOUNT is not a readable Firebase service account key');
  }
}

/** Mailjet's HTTPS API, for hosts that block SMTP. */
function mailjet() {
  const apiKey = process.env.MAILJET_API_KEY?.trim();
  const secretKey = process.env.MAILJET_SECRET_KEY?.trim();
  if (!apiKey && !secretKey) return null;
  if (!apiKey || !secretKey) throw new Error('Set both MAILJET_API_KEY and MAILJET_SECRET_KEY, or neither');
  return { apiKey, secretKey };
}

export function loadEnv() {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const prod = nodeEnv === 'production';
  const paymobKeys = ['PAYMOB_SECRET_KEY', 'PAYMOB_PUBLIC_KEY', 'PAYMOB_HMAC_SECRET', 'PAYMOB_INTEGRATION_IDS'];
  const paymobSet = paymobKeys.filter((k) => process.env[k]);
  if (paymobSet.length && paymobSet.length !== paymobKeys.length) {
    throw new Error(`Paymob is partially configured. Set all of: ${paymobKeys.join(', ')}`);
  }
  if (prod) {
    if (!mailjet()) required('SMTP_URL');
    required('MAIL_FROM');
    for (const k of ['APP_PUBLIC_URL', 'APP_WEB_URL']) {
      if (!required(k).startsWith('https://')) throw new Error(`${k} must use https in production`);
    }
  }
  return {
    nodeEnv,
    prod,
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    jwtSecret: secret('JWT_SECRET'),
    appSecret: secret('APP_SECRET'),
    corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: Number(process.env.TRUST_PROXY_HOPS ?? 0),
    publicUrl: process.env.APP_PUBLIC_URL ?? 'http://localhost:3000',
    webUrl: process.env.APP_WEB_URL ?? 'http://localhost:8080',
    swagger: process.env.ENABLE_SWAGGER ? process.env.ENABLE_SWAGGER === 'true' : !prod,
    smtpUrl: process.env.SMTP_URL,
    mailjet: mailjet(),
    googleClientIds: (process.env.GOOGLE_CLIENT_IDS ?? '').split(',').map((v) => v.trim()).filter(Boolean),
    mailFrom: process.env.MAIL_FROM ?? 'no-reply@localhost',
    storageDir: process.env.STORAGE_DIR ?? './storage',
    pdfFontPath: process.env.PDF_FONT_PATH,
    fcm: firebase(),
    runWorker: process.env.RUN_WORKER !== 'false',
    trialDays: Number(process.env.TRIAL_DAYS ?? 14),
    paymob: paymobSet.length
      ? {
          baseUrl: process.env.PAYMOB_BASE_URL ?? 'https://accept.paymob.com',
          secretKey: process.env.PAYMOB_SECRET_KEY!,
          publicKey: process.env.PAYMOB_PUBLIC_KEY!,
          hmacSecret: process.env.PAYMOB_HMAC_SECRET!,
          integrationIds: process.env.PAYMOB_INTEGRATION_IDS!.split(',').map((s) => Number(s.trim())),
        }
      : null,
  };
}

export const env = loadEnv();
