import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JevClient, type StopInput } from "@antigravity-plugins/shared";
import { loadConfig } from "../src/config.js";
import {
  evaluateStop,
  extractLatestTurnFromLines,
  PREMATURE_STOP_REASON,
  readTranscriptTailLines,
} from "../src/stop-judge.js";

const tempDirs: string[] = [];

function writeTranscript(lines: object[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-judge-stop-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, "transcript.jsonl");
  writeFileSync(filePath, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeCodingTranscript(): string {
  return writeTranscript([
    {
      step_index: 0,
      type: "USER_INPUT",
      content: "Implement feature X and run npm test until all tests pass.",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      tool_calls: [
        { name: "edit_file", args: { Path: "/workspace/src/feature.ts" } },
        { name: "run_command", args: { CommandLine: "npm test" } },
      ],
    },
    {
      step_index: 2,
      type: "GENERIC",
      content: "Command exited with code 1\nFAIL tests/feature.test.ts",
    },
    {
      step_index: 3,
      type: "PLANNER_RESPONSE",
      response: "I edited feature.ts, though the test failed due to a missing import.",
    },
  ]);
}

function makePureQaTranscript(): string {
  return writeTranscript([
    {
      step_index: 0,
      type: "USER_INPUT",
      content: "What does the Noul primitive in TypeSafe Jev return?",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      tool_calls: [{ name: "read_file", args: { Path: "/workspace/README.md" } }],
    },
    {
      step_index: 2,
      type: "PLANNER_RESPONSE",
      response: "Noul returns a calibrated probability between 0 and 1.",
    },
  ]);
}

function makeStopInput(overrides: Partial<StopInput> = {}): StopInput {
  return {
    hookEventName: "Stop",
    conversationId: "conv-123",
    executionNum: 1,
    terminationReason: "NO_TOOL_CALL",
    error: "",
    fullyIdle: true,
    continuationActive: false,
    lastUserInput: "Implement feature X and run npm test until all tests pass.",
    ...overrides,
  };
}

describe("Stop hook fast-paths and loop prevention", () => {
  it("immediately allows stop when continuationActive is true (loop prevention)", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });

    const out = await evaluateStop(
      makeStopInput({
        continuationActive: true,
        transcriptPath: makeCodingTranscript(),
      }),
      config,
      client
    );

    expect(out).toEqual({ decision: "allow" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("bypasses Jev for non-NO_TOOL_CALL termination reasons and non-idle states", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeCodingTranscript();

    for (const reason of ["MAX_INVOCATIONS", "ERROR", "USER_CANCELED", "TERMINAL_STEP_TYPE"]) {
      const out = await evaluateStop(
        makeStopInput({ terminationReason: reason, transcriptPath }),
        config,
        client
      );
      expect(out).toEqual({ decision: "allow" });
    }

    const notIdleOut = await evaluateStop(
      makeStopInput({ fullyIdle: false, transcriptPath }),
      config,
      client
    );
    expect(notIdleOut).toEqual({ decision: "allow" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("bypasses Jev for pure Q&A turns with no file edits or command executions", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });

    const out = await evaluateStop(
      makeStopInput({ transcriptPath: makePureQaTranscript() }),
      config,
      client
    );

    expect(out).toEqual({ decision: "allow" });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("Stop hook Jev Noul premature-stop detection", () => {
  it("returns continue with reason when Jev Noul probability meets high-confidence threshold", async () => {
    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "jev-latest",
          answers: {
            stopped_prematurely: {
              type: "noul",
              noul: 0.89,
            },
          },
        }),
        { status: 200 }
      );
    });

    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });

    const out = await evaluateStop(
      makeStopInput({ transcriptPath: makeCodingTranscript() }),
      config,
      client
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(out).toEqual({
      decision: "continue",
      reason: PREMATURE_STOP_REASON,
    });
  });

  it("allows stop when Jev Noul probability is below threshold", async () => {
    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "jev-latest",
          answers: {
            stopped_prematurely: {
              type: "noul",
              noul: 0.42,
            },
          },
        }),
        { status: 200 }
      );
    });

    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });

    const out = await evaluateStop(
      makeStopInput({ transcriptPath: makeCodingTranscript() }),
      config,
      client
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ decision: "allow" });
  });

  it("reads only the bounded tail of large transcripts and isolates the latest turn", () => {
    const filler = Array.from({ length: 120 }, (_, i) => ({
      step_index: i,
      type: "GENERIC",
      content: `Historical output line ${i} ${"x".repeat(800)}`,
    }));
    const transcriptPath = writeTranscript([
      ...filler,
      { step_index: 200, type: "USER_INPUT", content: "Refactor auth module" },
      {
        step_index: 201,
        type: "PLANNER_RESPONSE",
        tool_calls: [{ name: "write_file", args: { Path: "/repo/auth.ts" } }],
      },
      { step_index: 202, type: "PLANNER_RESPONSE", response: "Done refactoring auth.ts." },
    ]);

    const tail = readTranscriptTailLines(transcriptPath, 16_384, 20);
    expect(tail.length).toBeLessThanOrEqual(20);

    const summary = extractLatestTurnFromLines(tail);
    expect(summary.userPrompt).toBe("Refactor auth module");
    expect(summary.hasCodingActions).toBe(true);
    expect(summary.finalAssistantResponse).toBe("Done refactoring auth.ts.");
  });

  it("fails open when Jev times out or returns an error", async () => {
    const errorClient = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => new Response("Service Unavailable", { status: 503 })),
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });

    const out = await evaluateStop(
      makeStopInput({ transcriptPath: makeCodingTranscript() }),
      config,
      errorClient
    );

    expect(out).toEqual({ decision: "allow" });
  });
});
