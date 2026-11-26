import { describe, expect, it, vi } from "vitest";
import {
  buildSystemOneUrl,
  DEFAULT_JEV_MODEL,
  DEFAULT_TYPESAFE_BASE_URL,
  JevClient,
} from "@antigravity-plugins/shared";

describe("buildSystemOneUrl", () => {
  it("uses the official TypeSafe endpoint by default", () => {
    expect(buildSystemOneUrl()).toBe(`${DEFAULT_TYPESAFE_BASE_URL}/v1/systemone`);
    expect(buildSystemOneUrl("")).toBe(`${DEFAULT_TYPESAFE_BASE_URL}/v1/systemone`);
  });

  it("normalizes custom gateway baseUrl variants", () => {
    expect(buildSystemOneUrl("https://gateway.example.com")).toBe(
      "https://gateway.example.com/v1/systemone"
    );
    expect(buildSystemOneUrl("https://gateway.example.com/typesafe///")).toBe(
      "https://gateway.example.com/typesafe/v1/systemone"
    );
    expect(buildSystemOneUrl("https://gateway.example.com/v1")).toBe(
      "https://gateway.example.com/v1/systemone"
    );
    expect(buildSystemOneUrl("https://gateway.example.com/v1/systemone/")).toBe(
      "https://gateway.example.com/v1/systemone"
    );
  });
});

describe("JevClient", () => {
  it("formats Choice requests according to the TypeSafe OpenAPI schema", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          model: "jev-1.14.0",
          answers: {
            command_risk: {
              type: "choice",
              choice: "needs_confirmation",
              confidence: 0.91,
              probabilities: {
                safe: 0.04,
                needs_confirmation: 0.91,
                dangerous: 0.05,
              },
            },
          },
          usage: { input_tokens: 80, output_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const client = new JevClient({
      apiKey: "ts_test_key",
      baseUrl: "https://proxy.internal/jev/",
      fetchImpl: mockFetch,
    });

    const result = await client.askChoice(
      { command: "rm -rf build", cwd: "/repo" },
      {
        instructions: "Classify command risk",
        criteria: {
          safe: "Safe",
          needs_confirmation: "Needs confirmation",
          dangerous: "Dangerous",
        },
      },
      { questionId: "command_risk" }
    );

    expect(capturedUrl).toBe("https://proxy.internal/jev/v1/systemone");
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.headers).toMatchObject({
      Authorization: "Bearer ts_test_key",
      "Content-Type": "application/json",
    });

    const body = JSON.parse(String(capturedInit?.body));
    expect(body).toEqual({
      model: DEFAULT_JEV_MODEL,
      state: { command: "rm -rf build", cwd: "/repo" },
      questions: {
        command_risk: {
          type: "choice",
          instructions: "Classify command risk",
          criteria: {
            safe: "Safe",
            needs_confirmation: "Needs confirmation",
            dangerous: "Dangerous",
          },
        },
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.choice).toBe("needs_confirmation");
      expect(result.data.confidence).toBe(0.91);
    }
  });

  it("formats Noul requests and parses calibrated probability", async () => {
    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "jev-latest",
          answers: {
            stopped_prematurely: {
              type: "noul",
              noul: 0.88,
            },
          },
          usage: { input_tokens: 110, output_tokens: 8 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const client = new JevClient({
      apiKey: "ts_test_key",
      model: "jev-preview",
      fetchImpl: mockFetch,
    });

    const result = await client.askNoul(
      { lastUserInput: "Fix the test" },
      {
        instructions: "Did the agent stop prematurely?",
        criteria: { true: "Unfinished", false: "Done" },
      },
      { questionId: "stopped_prematurely" }
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.type).toBe("noul");
      expect(result.data.noul).toBe(0.88);
    }
  });

  it("fails safely when API key is missing without calling fetch", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "   ",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const result = await client.askNoul("state", { instructions: "test?" });
    expect(result.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("enforces timeout and fails safely on AbortError", async () => {
    const mockFetch: typeof fetch = vi.fn(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    );

    const client = new JevClient({
      apiKey: "ts_test_key",
      timeoutMs: 25,
      fetchImpl: mockFetch,
    });

    const result = await client.askNoul("state", { instructions: "test?" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("timed out");
    }
  });

  it("fails safely on non-2xx status, invalid JSON, and malformed answers", async () => {
    const http500Client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => new Response("server error", { status: 503 })),
    });
    const r1 = await http500Client.askNoul("s", { instructions: "q" });
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.status).toBe(503);
    }

    const badJsonClient = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => new Response("{not-json", { status: 200 })),
    });
    const r2 = await badJsonClient.askNoul("s", { instructions: "q" });
    expect(r2.ok).toBe(false);

    const badChoiceClient = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              model: "jev-latest",
              answers: {
                decision: {
                  type: "choice",
                  choice: "unknown_label",
                  confidence: 0.99,
                  probabilities: { unknown_label: 0.99 },
                },
              },
            }),
            { status: 200 }
          )
      ),
    });
    const r3 = await badChoiceClient.askChoice("s", {
      instructions: "q",
      criteria: { safe: "ok", dangerous: "bad" },
    });
    expect(r3.ok).toBe(false);
  });
});
