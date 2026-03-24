/** Groq exposes an OpenAI-compatible HTTP API. */
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';

export function getGroqApiKey(): string | undefined {
  return process.env.GROQ_API_KEY?.trim() || undefined;
}

/**
 * When `AI_SUMMARIZE_PROVIDER` is unset, prefer Groq if its key exists, else OpenAI, else Anthropic.
 */
export function defaultedAiProvider(): string {
  const explicit = process.env.AI_SUMMARIZE_PROVIDER?.trim().toLowerCase();
  if (explicit) return explicit;
  if (getGroqApiKey()) return 'groq';
  if (process.env.OPENAI_API_KEY?.trim()) return 'openai';
  if (process.env.ANTHROPIC_API_KEY?.trim()) return 'anthropic';
  return 'groq';
}

export const GROQ_KEY_MISSING =
  'GROQ_API_KEY is missing or empty but AI is set to use Groq. Add your key from https://console.groq.com/keys and restart the API.';
