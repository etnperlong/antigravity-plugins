/**
 * Configuration loader and optional debug logger for the `jev-judge` plugin.
 *
 * Resolution priority (highest to lowest):
 * 1. Process environment variables (`TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`,
 *    `JEV_MODEL`, `JEV_JUDGE_DISABLED`, `JEV_TIMEOUT_MS`, `JEV_JUDGE_DEBUG`)
 * 2. Persistent config.json in the resolved plugin data directory
 * 3. Built-in safe defaults
 */

import { appendFileSync, closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_TIMEOUT_MS,
  DEFAULT_TYPESAFE_BASE_URL,
  type SystemOneUsage,
} from "@antigravity-plugins/shared";

/**
 * JSON structure of the plugin's persistent config.json.
 */
export interface PersistedJevJudgeConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  disabled?: boolean;
  debug?: boolean;
  hooks?: {
    pretool?: boolean;
    stop?: boolean;
  };
  thresholds?: {
    pretoolAskConfidence?: number;
    pretoolDenyConfidence?: number;
    stopContinueProbability?: number;
  };
}

/**
 * Fully resolved runtime configuration for `jev-judge` hooks.
 */
export interface JevJudgeConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  disabled: boolean;
  debug: boolean;
  hooks: {
    pretool: boolean;
    stop: boolean;
  };
  thresholds: {
    pretoolAskConfidence: number;
    pretoolDenyConfidence: number;
    stopContinueProbability: number;
  };
  pluginDataDir: string | null;
}

export const DEFAULT_PRETOOL_ASK_CONFIDENCE = 0.65;
export const DEFAULT_PRETOOL_DENY_CONFIDENCE = 0.85;
export const DEFAULT_STOP_CONTINUE_PROBABILITY = 0.8;

function parseEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no") {
    return false;
  }
  return undefined;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

function parseProbability(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) {
    return value;
  }
  return fallback;
}

function readPersistedConfig(pluginDataDir: string | null): PersistedJevJudgeConfig {
  if (!pluginDataDir) {
    return {};
  }
  const configPath = path.join(pluginDataDir, "config.json");
  try {
    const raw = readFileSync(configPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as PersistedJevJudgeConfig;
  } catch {
    return {};
  }
}

/**
 * Loads `jev-judge` configuration by merging environment variables over
 * the plugin data directory's config.json and safe defaults.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): JevJudgeConfig {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  // Some agy workspace hook launches pass an empty PLUGIN_DATA.
  const pluginDataDir = env.JEV_JUDGE_DATA_DIR?.trim() || env.PLUGIN_DATA?.trim() ||
    (home && path.isAbsolute(home) ? path.join(home, ".gemini", "config", "plugin-data", "jev-judge") : null);
  const fileConfig = readPersistedConfig(pluginDataDir);

  const apiKey = (env.TYPESAFE_API_KEY?.trim() || fileConfig.apiKey?.trim() || "").trim();
  const baseUrl = (
    env.TYPESAFE_BASE_URL?.trim() ||
    fileConfig.baseUrl?.trim() ||
    DEFAULT_TYPESAFE_BASE_URL
  ).trim();
  const model = (
    env.JEV_MODEL?.trim() ||
    fileConfig.model?.trim() ||
    DEFAULT_JEV_MODEL
  ).trim();

  const timeoutMs =
    parsePositiveInt(env.JEV_TIMEOUT_MS) ??
    parsePositiveInt(fileConfig.timeoutMs) ??
    DEFAULT_JEV_TIMEOUT_MS;

  const envDisabled = parseEnvBoolean(env.JEV_JUDGE_DISABLED);
  const disabled = envDisabled ?? (fileConfig.disabled === true);

  const envDebug = parseEnvBoolean(env.JEV_JUDGE_DEBUG);
  const debug = envDebug ?? (fileConfig.debug === true);

  return {
    apiKey,
    baseUrl,
    model,
    timeoutMs,
    disabled,
    debug,
    hooks: {
      pretool: fileConfig.hooks?.pretool ?? true,
      stop: fileConfig.hooks?.stop ?? true,
    },
    thresholds: {
      pretoolAskConfidence: parseProbability(
        fileConfig.thresholds?.pretoolAskConfidence,
        DEFAULT_PRETOOL_ASK_CONFIDENCE
      ),
      pretoolDenyConfidence: parseProbability(
        fileConfig.thresholds?.pretoolDenyConfidence,
        DEFAULT_PRETOOL_DENY_CONFIDENCE
      ),
      stopContinueProbability: parseProbability(
        fileConfig.thresholds?.stopContinueProbability,
        DEFAULT_STOP_CONTINUE_PROBABILITY
      ),
    },
    pluginDataDir,
  };
}

/**
 * Metadata-only diagnostics file. The legacy `jev-judge.log` is deliberately
 * left untouched: it may contain raw command excerpts from older versions.
 */
export const DIAGNOSTICS_LOG_FILENAME = "jev-judge-diagnostics.jsonl";

const SAFE_EVENT = /^[a-z][a-z0-9_.]{0,63}$/;
const SAFE_CODE = /^[a-z][a-z0-9_]{0,31}$/;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

const DETAIL_CODE_KEYS: Record<string, true> = {
  code: true,
  decision: true,
  choice: true,
};
const DETAIL_NUMBER_KEYS: Record<string, true> = {
  latencyMs: true,
  status: true,
  confidence: true,
  noul: true,
  waitingForUser: true,
  threshold: true,
};

function sanitizeUsage(value: unknown): SystemOneUsage | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { input_tokens, output_tokens } = value as Record<string, unknown>;
  const isCount = (count: unknown): count is number =>
    typeof count === "number" && Number.isInteger(count) && count >= 0;
  return isCount(input_tokens) && isCount(output_tokens)
    ? { input_tokens, output_tokens }
    : undefined;
}

function sanitizeScores(value: unknown): Record<string, number> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const scores: Record<string, number> = {};
  for (const [key, score] of Object.entries(value)) {
    if (SAFE_CODE.test(key) && typeof score === "number" && Number.isFinite(score)) {
      scores[key] = score;
    }
  }
  return Object.keys(scores).length > 0 ? scores : undefined;
}

/**
 * Keeps only allowlisted metadata; request content, errors, paths, URLs and
 * provider-controlled labels are dropped rather than redacted.
 */
function sanitizeDetails(
  config: JevJudgeConfig,
  details: Record<string, unknown>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (key === "model") {
      if (
        typeof value === "string" &&
        SAFE_MODEL.test(value) &&
        !value.includes("://") &&
        !(config.apiKey.length > 0 && value.includes(config.apiKey))
      ) {
        safe.model = value;
      }
    } else if (key === "usage") {
      const usage = sanitizeUsage(value);
      if (usage) {
        safe.usage = usage;
      }
    } else if (key === "probabilities") {
      const scores = sanitizeScores(value);
      if (scores) {
        safe.probabilities = scores;
      }
    } else if (Object.hasOwn(DETAIL_CODE_KEYS, key)) {
      if (typeof value === "string" && SAFE_CODE.test(value)) {
        safe[key] = value;
      }
    } else if (Object.hasOwn(DETAIL_NUMBER_KEYS, key)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        safe[key] = value;
      }
    }
  }
  return safe;
}

/**
 * Appends a metadata-only diagnostic JSON line to
 * jev-judge-diagnostics.jsonl in the resolved data directory when debug is enabled.
 * Never logs credentials, request content, or provider text; never throws.
 */
export function logDebug(
  config: JevJudgeConfig,
  event: string,
  details: Record<string, unknown> = {}
): void {
  if (!config.debug || !config.pluginDataDir || !SAFE_EVENT.test(event)) {
    return;
  }
  try {
    mkdirSync(config.pluginDataDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(config.pluginDataDir, DIAGNOSTICS_LOG_FILENAME);
    const entry = {
      timestamp: new Date().toISOString(),
      event,
      ...sanitizeDetails(config, details),
    };
    const fd = openSync(logPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      0o600
    );
    try {
      if (!fstatSync(fd).isFile()) return;
      if (process.platform !== "win32") fchmodSync(fd, 0o600);
      appendFileSync(fd, JSON.stringify(entry) + "\n", "utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    // Debug logging must never break hook execution.
  }
}
