import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PRETOOL_ASK_CONFIDENCE,
  DEFAULT_PRETOOL_DENY_CONFIDENCE,
  DEFAULT_STOP_CONTINUE_PROBABILITY,
  DIAGNOSTICS_LOG_FILENAME,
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

  it("loads workspace config and writes diagnostics when agy leaves PLUGIN_DATA blank", () => {
    const home = createTempDir();
    const fallbackDir = path.join(home, ".gemini", "config", "plugin-data", "jev-judge");
    mkdirSync(fallbackDir, { recursive: true });
    writeFileSync(path.join(fallbackDir, "config.json"), JSON.stringify({ debug: true, hooks: { stop: false } }));

    const cfg = loadConfig({ HOME: home, PLUGIN_DATA: " " });
    expect(cfg.hooks.stop).toBe(false);
    logDebug(cfg, "stop.skip_disabled", { decision: "allow" });
    const entry = JSON.parse(readFileSync(path.join(fallbackDir, DIAGNOSTICS_LOG_FILENAME), "utf8"));
    expect(entry).toMatchObject({ event: "stop.skip_disabled", decision: "allow" });
  });

  it("keeps an explicit Jev data directory even when the host supplies PLUGIN_DATA", () => {
    const dir = createTempDir();
    const other = createTempDir();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ model: "jev-isolated" }));
    writeFileSync(path.join(other, "config.json"), JSON.stringify({ model: "jev-other" }));
    const cfg = loadConfig({ JEV_JUDGE_DATA_DIR: dir, PLUGIN_DATA: other });
    expect(cfg.model).toBe("jev-isolated");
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

  it("ignores malformed config.json gracefully and writes metadata-only diagnostics at 0600", () => {
    const dir = createTempDir();
    writeFileSync(path.join(dir, "config.json"), "{invalid-json");

    const cfg = loadConfig({ PLUGIN_DATA: dir, JEV_JUDGE_DEBUG: "1" });
    expect(cfg.apiKey).toBe("");
    expect(cfg.debug).toBe(true);

    logDebug(cfg, "test.event", {
      decision: "allow",
      command: "curl https://example.test?token=abc",
      error: "HTTP 500 from https://api.typesafe.ai/v1/systemone",
      cwd: "/workspace/project",
      event: "hijacked",
      model: "jev-latest",
      status: 500,
      latencyMs: 12,
      usage: { input_tokens: 7, output_tokens: 2 },
      probabilities: { safe: 0.1, "bad key!": 0.9 },
    });

    const logPath = path.join(dir, DIAGNOSTICS_LOG_FILENAME);
    const raw = readFileSync(logPath, "utf8");
    expect(raw).not.toContain("curl");
    expect(raw).not.toContain("typesafe");
    expect(raw).not.toContain("hijacked");

    const parsed = JSON.parse(raw.trim());
    expect(parsed.event).toBe("test.event");
    expect(parsed.decision).toBe("allow");
    expect(parsed.model).toBe("jev-latest");
    expect(parsed.status).toBe(500);
    expect(parsed.latencyMs).toBe(12);
    expect(parsed.usage).toEqual({ input_tokens: 7, output_tokens: 2 });
    expect(parsed.probabilities).toEqual({ safe: 0.1 });
    expect(parsed.command).toBeUndefined();
    expect(parsed.error).toBeUndefined();
    expect(parsed.cwd).toBeUndefined();
    expect(statSync(logPath).mode & 0o777).toBe(0o600);
    // The legacy log may hold raw excerpts and is intentionally left alone.
    expect(() => readFileSync(path.join(dir, "jev-judge.log"), "utf8")).toThrow();
  });

  it("drops a provider model value that contains the configured API key", () => {
    const dir = createTempDir();
    const secret = "skliveabc123";
    const cfg = loadConfig({ PLUGIN_DATA: dir, TYPESAFE_API_KEY: secret, JEV_JUDGE_DEBUG: "1" });

    logDebug(cfg, "test.model", { model: secret, decision: "allow" });

    const parsed = JSON.parse(readFileSync(path.join(dir, DIAGNOSTICS_LOG_FILENAME), "utf8").trim());
    expect(parsed.model).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("does not append diagnostics through a symlink", () => {
    const dir = createTempDir();
    const target = path.join(dir, "unrelated.txt");
    writeFileSync(target, "original");
    symlinkSync(target, path.join(dir, DIAGNOSTICS_LOG_FILENAME));
    const cfg = loadConfig({ PLUGIN_DATA: dir, JEV_JUDGE_DEBUG: "1" });

    logDebug(cfg, "test.event", { decision: "allow" });

    expect(readFileSync(target, "utf8")).toBe("original");
  });

  it("tightens permissions on a pre-existing diagnostics file", () => {
    const dir = createTempDir();
    const cfg = loadConfig({ PLUGIN_DATA: dir, JEV_JUDGE_DEBUG: "1" });
    const logPath = path.join(dir, DIAGNOSTICS_LOG_FILENAME);
    writeFileSync(logPath, "");
    chmodSync(logPath, 0o644);

    logDebug(cfg, "test.event", { decision: "allow" });

    expect(statSync(logPath).mode & 0o777).toBe(0o600);
  });
});
