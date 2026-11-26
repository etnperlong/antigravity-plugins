import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JevClient, type StopInput } from "@antigravity-plugins/shared";
import { DIAGNOSTICS_LOG_FILENAME, loadConfig } from "../src/config.js";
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

function makeTextOnlyTranscript(request: string, response: string, afterResponse: object[] = []): string {
  return writeTranscript([
    {
      step_index: 0,
      type: "USER_INPUT",
      source: "USER_EXPLICIT",
      content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>not part of the request</ADDITIONAL_METADATA>`,
    },
    { step_index: 1, type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content: response },
    ...afterResponse,
  ]);
}

function judgeResult(premature: number, waiting: number | undefined) {
  return Response.json({
    model: "jev-latest",
    answers: {
      stopped_prematurely: { type: "noul", noul: premature },
      ...(waiting === undefined ? {} : { waiting_for_user: { type: "noul", noul: waiting } }),
    },
  });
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

  it("bypasses Jev for non-normal termination reasons and non-idle states", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeCodingTranscript();

    for (const reason of ["MAX_INVOCATIONS", "ERROR", "USER_CANCELED", "TERMINAL_STEP_TYPE", "max_steps_exceeded", "error"]) {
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

  it("allows a second Stop in the same user turn even when agy reports continuationActive false", async () => {
    const mockFetch = vi.fn(async () => judgeResult(0.99, 0.01));
    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeTextOnlyTranscript("Fix the tests", "I'll fix them now.", [
      {
        step_index: 2,
        type: "SYSTEM_MESSAGE",
        source: "SYSTEM",
        content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\nStop hook blocked termination: ${PREMATURE_STOP_REASON}\n</SYSTEM_MESSAGE>`,
      },
      { step_index: 3, type: "PLANNER_RESPONSE", source: "MODEL", content: "I'll try again." },
    ]);

    expect(await evaluateStop(makeStopInput({ transcriptPath, continuationActive: false }), config, client))
      .toEqual({ decision: "allow" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("does not mistake a truncated transcript for a fresh user turn", async () => {
    const mockFetch = vi.fn(async () => judgeResult(0.99, 0.01));
    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeTextOnlyTranscript("Fix the tests", "I'll fix them now.", [
      ...Array.from({ length: 80 }, () => ({ type: "GENERIC", content: "Tool output" })),
      { type: "PLANNER_RESPONSE", content: "I'll try again." },
    ]);

    expect(await evaluateStop(makeStopInput({ transcriptPath, lastUserInput: "Fix the tests" }), config, client))
      .toEqual({ decision: "allow" });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("Stop hook Jev Noul premature-stop detection", () => {
  it("returns continue with reason when Jev Noul probability meets high-confidence threshold", async () => {
    const mockFetch = vi.fn(async () => judgeResult(0.89, 0.04));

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

  it.each(["NO_TOOL_CALL", "model_stop"])("judges a promise to act before any tool ran (%s)", async (terminationReason) => {
    const mockFetch = vi.fn<typeof fetch>(async () => judgeResult(0.94, 0.03));
    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeTextOnlyTranscript("Fix the failing test", "I'll run the test now.");

    expect(await evaluateStop(makeStopInput({ transcriptPath, terminationReason }), config, client))
      .toEqual({ decision: "continue", reason: PREMATURE_STOP_REASON });
    const body = JSON.parse(mockFetch.mock.calls[0]![1]?.body as string);
    expect(body.state).toEqual({
      lastUserInput: "Fix the failing test",
      recentTools: [],
      finalAssistantResponse: "I'll run the test now.",
    });
  });

  it.each([
    ["Publish the release after I approve", "The draft is ready. Do you approve publishing?", 0.99, 0.92],
    ["What does Noul return?", "It returns a probability.", 0.04, 0.03],
    ["Fix the failing test", "I'll run it now.", 0.96, undefined],
  ] as const)("allows a normal or uncertain stop for %s", async (request, reply, premature, waiting) => {
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => judgeResult(premature, waiting)),
    });
    const config = loadConfig({ TYPESAFE_API_KEY: "ts_test_key" });
    const transcriptPath = makeTextOnlyTranscript(request, reply);

    expect(await evaluateStop(makeStopInput({ transcriptPath }), config, client)).toEqual({ decision: "allow" });
  });

  it("allows stop when Jev Noul probability is below threshold", async () => {
    const mockFetch = vi.fn(async () => judgeResult(0.42, 0.08));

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
    expect(summary.toolActivities).toEqual(["write_file(path=/repo/auth.ts)"]);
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

  it("redacts transcript excerpts before truncation and logs metadata only", async () => {
    const secret = "skliveabc123";
    const dir = mkdtempSync(path.join(tmpdir(), "jev-judge-stop-diag-"));
    tempDirs.push(dir);
    const config = loadConfig({
      PLUGIN_DATA: dir,
      TYPESAFE_API_KEY: secret,
      JEV_JUDGE_DEBUG: "1",
    });
    let body:
      | { state: { lastUserInput: string; recentTools: string[]; finalAssistantResponse: string } }
      | undefined;
    const client = new JevClient({
      apiKey: secret,
      fetchImpl: vi.fn<typeof fetch>(async (_input, init) => {
        body = JSON.parse(String(init?.body));
        return Response.json({
          model: "jev-latest",
          usage: { input_tokens: 9, output_tokens: 2 },
          answers: {
            stopped_prematurely: { type: "noul", noul: 0.93 },
            waiting_for_user: { type: "noul", noul: 0.04 },
          },
        });
      }),
    });
    const transcriptPath = writeTranscript([
      { type: "USER_INPUT", content: `Fix auth with ${secret}` },
      {
        type: "PLANNER_RESPONSE",
        tool_calls: [
          {
            name: "run_command",
            args: { CommandLine: `curl -H "Authorization: Bearer ${secret}" https://example.test` },
          },
        ],
      },
      { type: "PLANNER_RESPONSE", content: `I'll run it now with ${secret}.` },
    ]);

    const out = await evaluateStop(makeStopInput({ transcriptPath }), config, client);

    expect(out).toEqual({ decision: "continue", reason: PREMATURE_STOP_REASON });
    expect(body?.state.lastUserInput).not.toContain(secret);
    expect(body?.state.finalAssistantResponse).not.toContain(secret);
    expect(body?.state.recentTools.join(" ")).not.toContain(secret);

    const raw = readFileSync(path.join(dir, DIAGNOSTICS_LOG_FILENAME), "utf8");
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain("Fix auth");
    expect(raw).not.toContain("run it now");
    expect(raw).not.toContain("example.test");
    expect(raw).not.toContain(transcriptPath);

    const entry = JSON.parse(raw.trim());
    expect(entry).toMatchObject({
      event: "stop.jev_decision",
      decision: "continue",
      noul: 0.93,
      waitingForUser: 0.04,
      model: "jev-latest",
      usage: { input_tokens: 9, output_tokens: 2 },
    });
    expect(typeof entry.latencyMs).toBe("number");
  });
});
