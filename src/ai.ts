/**
 * Cloudflare Workers AI text models used by the game: the strategy box, `@ai` in chat,
 * and the computer players. Every model here was tested on 2026-12-07 and answers quickly
 * with chat-style input. Reasoning models (gpt-oss, gemma-4, qwen3.8) are left out: they
 * spend the token budget thinking and often return no answer.
 */
export const AI_TEXT_MODELS: { id: string; name: string }[] = [
  { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', name: 'Llama 3.3 70B' },
  { id: '@cf/meta/llama-4-scout-17b-16e-instruct', name: 'Llama 4 Scout' },
  { id: '@cf/mistralai/mistral-small-3.1-24b-instruct', name: 'Mistral Small 3.1' },
  { id: '@cf/zai-org/glm-5.3', name: 'GLM 5.3' },
  { id: '@cf/deepseek-ai/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash' },
  { id: '@cf/qwen/qwen2.5-coder-32b-instruct', name: 'Qwen 2.5 Coder 32B' },
  { id: '@cf/ibm-granite/granite-4.0-h-micro', name: 'Granite 4.0 Micro' },
  { id: '@cf/meta/llama-3.1-8b-instruct-fast', name: 'Llama 3.1 8B Fast' },
  { id: '@cf/meta/llama-3.2-3b-instruct', name: 'Llama 3.2 3B' },
];

export const DEFAULT_TEXT_MODEL = AI_TEXT_MODELS[0].id;

/** Pulls the reply text out of any Workers AI text result shape. */
export function aiText(res: any): string {
  if (!res) return '';
  if (typeof res === 'string') return res.trim();
  if (typeof res.response === 'string') return res.response.trim();
  const choice = Array.isArray(res.choices) ? res.choices[0] : undefined;
  const fromChoice = choice?.message?.content ?? choice?.text;
  if (typeof fromChoice === 'string') return fromChoice.trim();
  if (Array.isArray(res.output)) {
    for (const item of res.output) {
      for (const part of item?.content || []) {
        if (typeof part?.text === 'string') return part.text.trim();
      }
    }
  }
  if (res.result) return aiText(res.result);
  return '';
}

/**
 * Runs a chat-style prompt and returns the reply text. If the model fails or answers with
 * nothing, it retries once on the default model, so a retired model degrades instead of breaking.
 */
export async function runText(
  ai: Ai,
  model: string | undefined,
  opts: { system?: string; prompt: string; maxTokens?: number }
): Promise<string> {
  const messages = [
    ...(opts.system ? [{ role: 'system', content: opts.system }] : []),
    { role: 'user', content: opts.prompt },
  ];
  const tried = new Set<string>();
  let lastError: unknown;
  for (const m of [model || DEFAULT_TEXT_MODEL, DEFAULT_TEXT_MODEL]) {
    if (tried.has(m)) continue;
    tried.add(m);
    try {
      const text = aiText(await (ai as any).run(m, { messages, max_tokens: opts.maxTokens ?? 256 }));
      if (text) return text;
    } catch (e) {
      lastError = e;
      console.warn(`AI model ${m} failed:`, (e as any)?.message || e);
    }
  }
  if (lastError) throw lastError;
  return '';
}
