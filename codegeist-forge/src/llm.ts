/**
 * Cordane — Contract Control
 * LLM service.
 *
 * Uses the Atlassian Forge LLMs API (`@forge/llm`) for interpretation,
 * extraction and change classification. Deterministic application logic owns
 * all state transitions, validation and verification.
 *
 * A failed LLM request NEVER produces a successful verdict. It produces an
 * explicit REQUIRES_HUMAN_REVIEW state or a truthful failure.
 *
 * The SDK is required lazily so the action layer and its tests run in a plain
 * Node process without the Forge runtime present.
 */

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMOptions {
  temperature?: number;
  maxTokens?: number;
}

export interface LLMResult {
  ok: boolean;
  content?: string;
  error?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}

/**
 * The model used for extraction and classification.
 *
 * `claude-sonnet-4-6` is ACTIVE and supports the `temperature` parameter.
 * Models such as `claude-opus-5` reject `temperature` entirely, so the model
 * is chosen deliberately rather than hard-coded to the newest one.
 */
export const DEFAULT_MODEL = "claude-sonnet-4-6";

/**
 * LLMProvider abstracts the Forge LLMs API so the same action layer can be
 * tested with a deterministic stub and run in production on Forge.
 */
export class LLMProvider {
  private llmModule: { chat: (prompt: any) => Promise<any> } | null = null;

  constructor(llmModule?: { chat: (prompt: any) => Promise<any> }) {
    if (llmModule) {
      this.llmModule = llmModule;
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require("@forge/llm");
      if (mod && typeof mod.chat === "function") {
        this.llmModule = mod;
      }
    } catch {
      // @forge/llm not available; calls will fail gracefully and truthfully.
    }
  }

  isAvailable(): boolean {
    return this.llmModule !== null;
  }

  async complete(messages: LLMMessage[], opts: LLMOptions = {}): Promise<LLMResult> {
    if (!this.llmModule) {
      return {
        ok: false,
        error: "Forge LLMs API not available in this environment",
      };
    }
    try {
      const response = await this.llmModule.chat({
        model: DEFAULT_MODEL,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_completion_tokens: opts.maxTokens ?? 2000,
      });
      const content = normaliseContent(response?.choices?.[0]?.message?.content);
      if (!content) {
        return { ok: false, error: "LLM returned empty content" };
      }
      return { ok: true, content, usage: response?.usage };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message ?? String(err),
      };
    }
  }

  /**
   * Complete and parse JSON.
   *
   * The Forge LLMs API has no structured-output mode, so the prompt asks for
   * JSON and the response is parsed defensively — markdown fences are
   * stripped, and the first balanced JSON object is extracted. Never throws:
   * a malformed response is a reported failure, not an exception that would
   * abort a transaction midway.
   */
  async completeJson<T = unknown>(
    messages: LLMMessage[],
    opts: LLMOptions = {}
  ): Promise<{ ok: true; data: T } | { ok: false; error: string; raw?: string }> {
    const result = await this.complete(messages, opts);
    if (!result.ok || !result.content) {
      return { ok: false, error: result.error ?? "LLM returned empty content" };
    }
    const parsed = parseJsonObject(result.content);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error, raw: result.content };
    }
    return { ok: true, data: parsed.data as T };
  }
}

/* ------------------------------------------------------------------ */
/* Response normalisation                                              */
/* ------------------------------------------------------------------ */

/** Flatten the API's `string | ContentPart[]` content into a string. */
export function normaliseContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  return "";
}

/**
 * Extract a JSON object from a model response.
 *
 * Handles a bare object, a fenced code block, and an object embedded in
 * surrounding prose. Returns a structured failure when no object is found —
 * it never returns a partially-parsed value.
 */
export function parseJsonObject(
  text: string
): { ok: true; data: unknown } | { ok: false; error: string } {
  const trimmed = text.trim();

  const candidates: string[] = [];
  if (trimmed.startsWith("{")) candidates.push(trimmed);

  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence && fence[1]) candidates.push(fence[1].trim());

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      return { ok: true, data: JSON.parse(candidate) };
    } catch {
      // try the next candidate
    }
  }

  return {
    ok: false,
    error: "LLM response did not contain a parseable JSON object",
  };
}

export const llm = new LLMProvider();
