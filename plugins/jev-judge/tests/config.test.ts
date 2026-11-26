import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PRETOOL_ASK_CONFIDENCE,
  DEFAULT_PRETOOL_DENY_CONFIDENCE,
  DEFAULT_STOP_CONTINUE_PROBABILITY,
  loadConfig,
  logDebug,
} from "../src/config.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-judge-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadConfig", () => {
  it("returns safe defaults when no env or config file is present", () => {
    const cfg = loadConfig({});
    expect(cfg.apiKey).toBe("");
    expect(cfg.baseUrl).toBe("https://api.typesafe.ai");
    expect(cfg.model).toBe("jev-latest");
    expect(cfg.timeoutMs).toBe(2000);
    expect(cfg.disabled).toBe(false);
    expect(cfg.debug).toBe(false);
    expect(cfg.hooks).toEqual({ pretool: true, stop: true });
    expect(cfg.thresholds).toEqual({
      pretoolAskConfidence: DEFAULT_PRETOOL_ASK_CONFIDENCE,
      pretoolDenyConfidence: DEFAULT_PRETOOL_DENY_CONFIDENCE,
      stopContinueProbability: DEFAULT_STOP_CONTINUE_PROBABILITY,
    });
  });

  it("loads persistent settings from $PLUGIN_DATA/config.json", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        apiKey: "ts_from_file",
        baseUrl: "https://custom.gateway.dev",
        model: "jev-custom",
        timeoutMs: 1500,
        debug: true,
        hooks: { pretool: true, stop: false },
        thresholds: {
          pretoolAskConfidence: 0.7,
          pretoolDenyConfidence: 0.9,
          stopContinueProbability: 0.85,
        },
      })
    );

    const cfg = loadConfig({ PLUGIN_DATA: dir });
    expect(cfg.apiKey).toBe("ts_from_file");
    expect(cfg.baseUrl).toBe("https://custom.gateway.dev");
    expect(cfg.model).toBe("jev-custom");
    expect(cfg.timeoutMs).toBe(1500);
    expect(cfg.debug).toBe(true);
    expect(cfg.hooks).toEqual({ pretool: true, stop: false });
    expect(cfg.thresholds).toEqual({
      pretoolAskConfidence: 0.7,
      pretoolDenyConfidence: 0.9,
      stopContinueProbability: 0.85,
    });
  });

  it("prioritizes environment variables over $PLUGIN_DATA/config.json", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        apiKey: "ts_from_file",
        baseUrl: "https://file.gateway.dev",
        model: "jev-file",
        disabled: false,
      })
    );

    const cfg = loadConfig({
      PLUGIN_DATA: dir,
      TYPESAFE_API_KEY: "ts_from_env",
      TYPESAFE_BASE_URL: "https://env.gateway.dev",
      JEV_MODEL: "jev-env",
      JEV_JUDGE_DISABLED: "true",
    });

    expect(cfg.apiKey).toBe("ts_from_env");
    expect(cfg.baseUrl).toBe("https://env.gateway.dev");
    expect(cfg.model).toBe("jev-env");
    expect(cfg.disabled).toBe(true);
  });

  it("ignores malformed config.json gracefully and supports debug logging", () => {
    const dir = createTempDir();
    writeFileSync(path.join(dir, "config.json"), "{invalid-json");

    const cfg = loadConfig({ PLUGIN_DATA: dir, JEV_JUDGE_DEBUG: "1" });
    expect(cfg.apiKey).toBe("");
    expect(cfg.debug).toBe(true);

    logDebug(cfg, "test.event", { decision: "allow" });
    const logContent = readFileSync(path.join(dir, "jev-judge.log"), "utf8").trim();
    const parsed = JSON.parse(logContent);
    expect(parsed.event).toBe("test.event");
    expect(parsed.decision).toBe("allow");
  });
});
