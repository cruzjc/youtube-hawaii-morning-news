import path from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  APP_BASE_URL: z.url(),
  DATA_DIR: z.string().default(path.resolve(process.cwd(), "data")),
  DB_PATH: z.string().default(path.resolve(process.cwd(), "data", "app.db")),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  TOKEN_ENCRYPTION_KEY_BASE64: z.string().min(1)
});

export interface AppConfig {
  port: number;
  host: string;
  appBaseUrl: string;
  dataDir: string;
  dbPath: string;
  googleClientId: string;
  googleClientSecret: string;
  tokenEncryptionKey: Buffer;
}

export function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${parsed.error.issues.map((issue) => `- ${issue.path.join(".")}: ${issue.message}`).join("\n")}`);
  }

  const key = Buffer.from(parsed.data.TOKEN_ENCRYPTION_KEY_BASE64, "base64");
  if (key.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY_BASE64 must decode to exactly 32 bytes.");
  }

  if (!existsSync(parsed.data.DATA_DIR)) {
    mkdirSync(parsed.data.DATA_DIR, { recursive: true });
  }

  const dbDirectory = path.dirname(parsed.data.DB_PATH);
  if (!existsSync(dbDirectory)) {
    mkdirSync(dbDirectory, { recursive: true });
  }

  return {
    port: parsed.data.PORT,
    host: parsed.data.HOST,
    appBaseUrl: parsed.data.APP_BASE_URL,
    dataDir: parsed.data.DATA_DIR,
    dbPath: parsed.data.DB_PATH,
    googleClientId: parsed.data.GOOGLE_CLIENT_ID,
    googleClientSecret: parsed.data.GOOGLE_CLIENT_SECRET,
    tokenEncryptionKey: key
  };
}
