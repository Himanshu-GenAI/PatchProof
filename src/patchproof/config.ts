import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const allowedKeys = new Set([
  "SONARQUBE_URL",
  "SONARQUBE_TOKEN",
  "SONARQUBE_PROJECT_KEY",
  "SONARQUBE_ORGANIZATION",
]);

export type LiveSonarConfig = {
  url: string;
  token: string;
  projectKey: string;
  organization: string;
};

const unquote = (value: string): string => {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
};

export function loadDotEnv(projectRoot: string = process.cwd()): void {
  const envPath = resolve(projectRoot, ".env");
  if (!existsSync(envPath)) return;

  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    if (!allowedKeys.has(key) || process.env[key]) continue;
    process.env[key] = unquote(line.slice(separator + 1).trim());
  }
}

export function requireLiveSonarConfig(): LiveSonarConfig {
  const values = {
    url: process.env.SONARQUBE_URL,
    token: process.env.SONARQUBE_TOKEN,
    projectKey: process.env.SONARQUBE_PROJECT_KEY,
    organization: process.env.SONARQUBE_ORGANIZATION,
  };
  const environmentNames: Record<keyof typeof values, string> = {
    url: "SONARQUBE_URL",
    token: "SONARQUBE_TOKEN",
    projectKey: "SONARQUBE_PROJECT_KEY",
    organization: "SONARQUBE_ORGANIZATION",
  };
  const missing = Object.entries(values)
    .filter(([, value]) => !value)
    .map(([key]) => environmentNames[key as keyof typeof values]);
  if (missing.length > 0) {
    throw new Error(`Live SonarQube configuration is missing: ${missing.join(", ")}`);
  }
  return values as LiveSonarConfig;
}
