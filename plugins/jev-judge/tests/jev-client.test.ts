import { describe, expect, it, vi } from "vitest";
import {
  buildSystemOneUrl,
  DEFAULT_JEV_MODEL,
  DEFAULT_TYPESAFE_BASE_URL,
  JevClient,
  redactJevText,
  type JevContent,
} from "@antigravity-plugins/shared";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function noulPayload(noul: number, model = "jev-latest"): unknown {
  return { model, answers: { check: { type: "noul", noul } } };
}

function choicePayload(choice: string, confidence: number, probabilities: Record<string, number>): unknown {
  return {
    model: "jev-latest",
    answers: { decision: { type: "choice", choice, confidence, probabilities } },
  };
}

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

describe("redactJevText", () => {
  it("redacts the exact configured key and standard credential shapes", () => {
    const awsKey = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
    const openAiKey = ["sk", "abcdefghijklmnopqrstuvwx"].join("-");
    expect(redactJevText("key ts_live_secret_123 used", "ts_live_secret_123")).toBe(
      "key [REDACTED] used"
    );
    expect(redactJevText("short zz9 key", "zz9")).toBe("short [REDACTED] key");
    expect(redactJevText("Authorization: Bearer abcdef123456")).not.toContain("abcdef123456");
    expect(redactJevText("Basic dXNlcjpwYXNzd29yZA==")).toBe("Basic [REDACTED]");
    expect(redactJevText('password: "hunter2"')).toBe("password=[REDACTED]");
    expect(redactJevText("API_KEY=abcdef123456")).toBe("API_KEY=[REDACTED]");
    expect(redactJevText("TYPESAFE_API_KEY: abcdef123456")).toBe("TYPESAFE_API_KEY=[REDACTED]");
    expect(redactJevText("AWS_SECRET_ACCESS_KEY=abcdef123456")).toBe(
      "AWS_SECRET_ACCESS_KEY=[REDACTED]"
    );
    expect(redactJevText("aws_secret_access_key=abcdef123456")).toBe(
      "aws_secret_access_key=[REDACTED]"
    );
    expect(redactJevText("deploy --token abcdef --verbose")).toBe(
      "deploy --token [REDACTED] --verbose"
    );
    expect(redactJevText("deploy --api-key=abc")).toBe("deploy --api-key=[REDACTED]");
    expect(redactJevText("https://user:pa55word@example.com/path")).toBe(
      "https://[REDACTED]@example.com/path"
    );
    expect(redactJevText("https://example.com/x?token=abcdef123&a=1")).toBe(
      "https://example.com/x?token=[REDACTED]&a=1"
    );
    expect(redactJevText(awsKey)).toBe("[REDACTED]");
    expect(redactJevText(`ghp_${"a".repeat(36)}`)).toBe("[REDACTED]");
    expect(redactJevText(openAiKey)).toBe("[REDACTED]");
  });

  it("redacts PEM private key blocks whole", () => {
    const pem = ["-----BEGIN", "PRIVATE", "KEY-----", "test-body", "-----END", "PRIVATE", "KEY-----"].join(
      " "
    );
    expect(redactJevText(`before ${pem} after`)).toBe("before [REDACTED] after");
  });

  it("preserves ordinary prose", () => {
    const ordinary = "Fix the failing test, then tighten the key: value mapping and the token budget.";
    expect(redactJevText(ordinary)).toBe(ordinary);
    expect(redactJevText("Publish the release after I approve", "ts_test_key")).toBe(
      "Publish the release after I approve"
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
    expect(capturedInit?.redirect).toBe("error");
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
      expect(result.model).toBe("jev-1.14.0");
      expect(result.usage).toEqual({ input_tokens: 80, output_tokens: 10 });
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

  it("returns model, usage, and latency that covers body parsing", async () => {
    let now = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const mockFetch: typeof fetch = vi.fn(async () => {
        return {
          ok: true,
          status: 200,
          json: async () => {
            now += 25; // simulate parse time deterministically
            return {
              model: "jev-1.14.0",
              answers: { check: { type: "noul", noul: 0.5, leak: "provider text" } },
              usage: { input_tokens: 3, output_tokens: 1, extra: "provider text" },
              extra: "provider text",
            };
          },
        } as unknown as Response;
      });

      const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });
      const result = await client.systemOne("state", { check: { type: "noul" } });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.model).toBe("jev-1.14.0");
        expect(result.usage).toEqual({ input_tokens: 3, output_tokens: 1 });
        expect(result.latencyMs).toBe(25);
        expect(JSON.stringify(result.data)).not.toContain("provider text");
        expect(result.data.answers.check).toEqual({ type: "noul", noul: 0.5 });
      }
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("redacts credentials from outbound state, instructions, and criteria", async () => {
    let capturedInit: RequestInit | undefined;
    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      capturedInit = init;
      return jsonResponse({
        model: "jev-latest",
        answers: {
          decision: {
            type: "choice",
            choice: "safe",
            confidence: 0.9,
            probabilities: { safe: 0.9, dangerous: 0.1 },
          },
        },
      });
    });
    const apiKey = "ts_live_secret_key_123";
    const client = new JevClient({ apiKey, fetchImpl: mockFetch });

    const nestedState = JSON.parse(
      '{"__proto__": {"password": "hunter2pass"}, "command": "curl https://bob:pa55word@example.com/x?token=sekret123", "env": {"API_KEY": "abcdef123456", "PORT": "3000"}, "ts_live_secret_key_123": "ordinary value"}'
    );
    const result = await client.askChoice(
      nestedState as JevContent,
      {
        instructions: `Use Authorization: Bearer abcdef123456 with ${apiKey}`,
        criteria: { safe: "Nothing secret", dangerous: "Never send this key" },
      },
      { questionId: "decision" }
    );

    expect(result.ok).toBe(true);
    const body = JSON.parse(String(capturedInit?.body));
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain("abcdef123456");
    expect(serialized).not.toContain("sekret123");
    expect(serialized).not.toContain("hunter2pass");
    expect(serialized).not.toContain("pa55word");
    expect(body.state.command).toContain("[REDACTED]@example.com");
    expect(body.state.command).toContain("token=[REDACTED]");
    expect(body.state.env).toEqual({ API_KEY: "[REDACTED]", PORT: "3000" });
    expect(body.state["[REDACTED]"]).toBe("ordinary value");
    expect(body.state["__proto__"]).toEqual({ password: "[REDACTED]" });
    expect(({} as Record<string, unknown>).password).toBeUndefined();
    expect(capturedInit?.headers).toMatchObject({ Authorization: `Bearer ${apiKey}` });
  });

  it("rejects structural IDs and labels that redaction would alter", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_live_secret_key_123",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const secretId = await client.systemOne("state", {
      ts_live_secret_key_123: { type: "noul" },
    });
    expect(secretId.ok).toBe(false);
    if (!secretId.ok) {
      expect(secretId.code).toBe("invalid_request");
    }

    const secretLabel = await client.askChoice("state", {
      criteria: { safe: "ok", [`ghp_${"a".repeat(36)}`]: "bad" },
    });
    expect(secretLabel.ok).toBe(false);
    if (!secretLabel.ok) {
      expect(secretLabel.code).toBe("invalid_request");
    }

    const emptyCriteria = await client.askChoice("state", { criteria: {} });
    expect(emptyCriteria.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("supports prototype-like answer and probability keys without pollution", async () => {
    const mockFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({
        model: "jev-latest",
        answers: {
          decision: {
            type: "choice",
            choice: "__proto__",
            confidence: 0.7,
            probabilities: JSON.parse('{"__proto__": 0.7, "safe": 0.3}'),
          },
        },
      })
    );
    const client = new JevClient({ apiKey: "ts_test_key", fetchImpl: mockFetch });

    const result = await client.askChoice("state", {
      criteria: Object.fromEntries([
        ["__proto__", "dangerous"],
        ["safe", "fine"],
      ]),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.choice).toBe("__proto__");
      expect(result.data.probabilities["__proto__"]).toBeCloseTo(0.7);
      expect(Object.getPrototypeOf(result.data.probabilities)).toBe(Object.prototype);
    }
    expect(({} as Record<string, unknown>).safe).toBeUndefined();
  });

  it("maps every failure to a fixed message and stable code", async () => {
    const missingKeyFetch = vi.fn();
    const missingKey = await new JevClient({
      apiKey: "   ",
      fetchImpl: missingKeyFetch as unknown as typeof fetch,
    }).askNoul("state", { instructions: "test?" });
    expect(missingKey).toMatchObject({ ok: false, code: "missing_api_key", latencyMs: 0 });
    expect(missingKeyFetch).not.toHaveBeenCalled();

    const cases: Array<[number, string]> = [
      [401, "auth"],
      [403, "auth"],
      [429, "rate_limit"],
      [400, "invalid_request"],
      [422, "invalid_request"],
      [500, "http"],
      [503, "http"],
    ];
    for (const [status, code] of cases) {
      const client = new JevClient({
        apiKey: "ts_test_key",
        fetchImpl: vi.fn(async () => new Response("secret server detail", { status })),
      });
      const result = await client.askNoul("state", { instructions: "test?" });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code, `status ${status}`).toBe(code);
        expect(result.status).toBe(status);
        expect(result.error).not.toContain("secret server detail");
        expect(result.error).toContain(String(status));
      }
    }

    const badJson = await new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => new Response("{not-json", { status: 200 })),
    }).askNoul("state", { instructions: "test?" });
    expect(badJson).toMatchObject({ ok: false, code: "invalid_response" });

    const network = await new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: vi.fn(async () => {
        throw new TypeError("fetch failed for https://user:pw@gateway");
      }),
    }).askNoul("state", { instructions: "test?" });
    expect(network.ok).toBe(false);
    if (!network.ok) {
      expect(network.code).toBe("network");
      expect(network.error).not.toContain("pw@gateway");
    }

    const timeout = await new JevClient({
      apiKey: "ts_test_key",
      timeoutMs: 25,
      fetchImpl: vi.fn((_input, init) => {
        const { promise, reject } = Promise.withResolvers<Response>();
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
        return promise;
      }),
    }).askNoul("state", { instructions: "test?" });
    expect(timeout.ok).toBe(false);
    if (!timeout.ok) {
      expect(timeout.code).toBe("timeout");
      expect(timeout.error).toContain("timed out");
    }

    // Headers arrived, then the body parse was aborted: still a timeout, not an invalid body.
    const bodyAbort = await new JevClient({
      apiKey: "ts_test_key",
      timeoutMs: 25,
      fetchImpl: vi.fn(async () => {
        return {
          ok: true,
          status: 200,
          json: async () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            throw err;
          },
        } as unknown as Response;
      }),
    }).askNoul("state", { instructions: "test?" });
    expect(bodyAbort).toMatchObject({ ok: false, code: "timeout" });
  });

  it("validates the response model, usage, and every requested answer", async () => {
    const askNoul = async (payload: unknown) =>
      new JevClient({
        apiKey: "ts_test_key",
        fetchImpl: vi.fn(async () => jsonResponse(payload)),
      }).askNoul("state", { instructions: "test?" });

    const assertInvalid = async (payload: unknown) => {
      const result = await askNoul(payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("invalid_response");
      }
    };

    await assertInvalid({ answers: { check: { type: "noul", noul: 0.5 } } });
    await assertInvalid(noulPayload(0.5, "bad model id"));
    await assertInvalid(noulPayload(0.5, "https://gateway.internal/jev"));
    await assertInvalid(noulPayload(0.5, ["sk", "abcdefghijklmnopqrstuvwx"].join("-")));
    expect((await askNoul(noulPayload(0.5, "vendor/model:1"))).ok).toBe(true);

    const keyShaped = "sk-test-key-abcdefghij";
    const echoedKey = await new JevClient({
      apiKey: keyShaped,
      fetchImpl: vi.fn(async () => jsonResponse(noulPayload(0.5, keyShaped))),
    }).askNoul("state", { instructions: "test?" });
    expect(echoedKey).toMatchObject({ ok: false, code: "invalid_response" });
    await assertInvalid({ ...(noulPayload(0.5) as object), usage: { input_tokens: 1 } });
    await assertInvalid({ ...(noulPayload(0.5) as object), usage: { input_tokens: -1, output_tokens: 1 } });
    await assertInvalid({ model: "jev-latest", answers: [] });
    await assertInvalid({ model: "jev-latest", answers: {} });
    await assertInvalid({ model: "jev-latest", answers: { other: { type: "noul", noul: 0.5 } } });
    await assertInvalid({ model: "jev-latest", answers: { check: { type: "noul", noul: 1.5 } } });
    await assertInvalid({ model: "jev-latest", answers: { check: { type: "noul", noul: -0.1 } } });
    await assertInvalid({ model: "jev-latest", answers: { check: { type: "noul", noul: "0.5" } } });
    await assertInvalid({ model: "jev-latest", answers: { check: { type: "choice", choice: "safe", confidence: 1, probabilities: { safe: 1 } } } });
  });

  it("validates Choice labels, bounded probabilities, and the declared distribution", async () => {
    const ask = async (payload: unknown) =>
      new JevClient({
        apiKey: "ts_test_key",
        fetchImpl: vi.fn(async () => jsonResponse(payload)),
      }).askChoice("state", {
        criteria: Object.fromEntries([
          ["safe", "ok"],
          ["dangerous", "bad"],
        ]),
      });

    const assertInvalid = async (payload: unknown) => {
      const result = await ask(payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("invalid_response");
      }
    };

    await assertInvalid(choicePayload("unknown", 0.9, { safe: 0.1, dangerous: 0.9 }));
    await assertInvalid(choicePayload("safe", 1.5, { safe: 1.5, dangerous: 0 }));
    await assertInvalid(choicePayload("safe", -0.1, { safe: -0.1, dangerous: 1.1 }));
    await assertInvalid(choicePayload("safe", 0.9, { safe: 0.9 }));
    await assertInvalid(choicePayload("safe", 0.9, { safe: 0.9, dangerous: 0.1, extra: 0 }));
    await assertInvalid({
      model: "jev-latest",
      answers: { decision: { type: "choice", choice: "safe", confidence: 0.9 } },
    });
    await assertInvalid({
      model: "jev-latest",
      answers: {
        decision: {
          type: "choice",
          choice: "safe",
          confidence: 0.9,
          probabilities: { safe: 0.9, dangerous: "0.1" },
        },
      },
    });
  });

  it("does not contact the network for invalid local questions", async () => {
    const mockFetch = vi.fn();
    const client = new JevClient({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const empty = await client.systemOne("state", {});
    expect(empty).toMatchObject({ ok: false, code: "invalid_request" });

    const badNoul = await client.systemOne("state", {
      check: { type: "noul", criteria: { maybe: "not allowed" } } as never,
    });
    expect(badNoul).toMatchObject({ ok: false, code: "invalid_request" });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
