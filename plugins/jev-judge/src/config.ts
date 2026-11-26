/**
 * Configuration loader and optional debug logger for the `jev-judge` plugin.
 *
 * Resolution priority (highest to lowest):
 * 1. Process environment variables (`TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`,
 *    `JEV_MODEL`, `JEV_JUDGE_DISABLED`, `JEV_TIMEOUT_MS`, `JEV_JUDGE_DEBUG`)
 * 2. Persistent plugin config file at `$PLUGIN_DATA/config.json`
 * 3. Built-in safe defaults
 */

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_TIMEOUT_MS,
  DEFAULT_TYPESAFE_BASE_URL,
} from "@antigravity-plugins/shared";

/**
 * JSON structure persisted in `$PLUGIN_DATA/config.json`.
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
 * `$PLUGIN_DATA/config.json` and safe defaults.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): JevJudgeConfig {
  const pluginDataDir = env.PLUGIN_DATA?.trim() ? env.PLUGIN_DATA.trim() : null;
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
 * Appends a structured diagnostic JSON line to `$PLUGIN_DATA/jev-judge.log`
 * when `debug` mode is enabled. Never logs credentials and never throws.
 */
export function logDebug(
  config: JevJudgeConfig,
  event: string,
  details: Record<string, unknown> = {}
): void {
  if (!config.debug || !config.pluginDataDir) {
    return;
  }
  try {
    mkdirSync(config.pluginDataDir, { recursive: true });
    const logPath = path.join(config.pluginDataDir, "jev-judge.log");
    const entry = {
      timestamp: new Date().toISOString(),
      event,
      ...details,
    };
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Debug logging must never break hook execution.
  }
}
