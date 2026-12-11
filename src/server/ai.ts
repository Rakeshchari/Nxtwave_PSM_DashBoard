/**
 * Writes text with an AI model: Gemini first, Mistral as the backup.
 * GEMINI_API_KEY / MISTRAL_API_KEY may hold several keys separated by commas; they are tried in order.
 * Keys stay on the server and are never part of an error message.
 */
import { env } from './env';
import { HttpError, badRequest } from './errors';

export interface Generated { text: string; model: string }
type Fetch = typeof fetch;

const TIMEOUT_MS = 180_000;

async function post(f: Fetch, url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  const res = await f(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${res.status} ${String(data?.error?.message ?? data?.message ?? res.statusText).slice(0, 200)}`);
  return data;
}

async function gemini(f: Fetch, key: string, system: string, input: string): Promise<Generated> {
  const model = env.geminiModel;
  const d = await post(f, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: input }] }],
    generationConfig: { temperature: 0.2 },
  });
  const c = d?.candidates?.[0];
  let text = (c?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('').trim();
  if (!text) throw new Error(`empty answer (${c?.finishReason ?? d?.promptFeedback?.blockReason ?? 'no reason given'})`);
  if (c?.finishReason === 'MAX_TOKENS') text += '\n\n_The document was cut off because it became too long. Select fewer drill-downs and generate again._';
  return { text, model };
}

async function mistral(f: Fetch, key: string, system: string, input: string): Promise<Generated> {
  const model = env.mistralModel;
  const d = await post(f, 'https://api.mistral.ai/v1/chat/completions', { Authorization: `Bearer ${key}` }, {
    model, temperature: 0.2, messages: [{ role: 'system', content: system }, { role: 'user', content: input }],
  });
  const text = String(d?.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new Error('empty answer');
  return { text, model };
}

const keys = (v: string) => v.split(',').map((k) => k.trim()).filter(Boolean);
export const aiReady = () => keys(env.geminiApiKey).length + keys(env.mistralApiKey).length > 0;

export async function generateText(system: string, input: string, f: Fetch = fetch): Promise<Generated> {
  const tries = [
    ...keys(env.geminiApiKey).map((k) => ({ name: 'Gemini', run: () => gemini(f, k, system, input) })),
    ...keys(env.mistralApiKey).map((k) => ({ name: 'Mistral', run: () => mistral(f, k, system, input) })),
  ];
  if (!tries.length) throw badRequest('No AI key is set. Add GEMINI_API_KEY (and optionally MISTRAL_API_KEY) to the server settings.');
  const problems: string[] = [];
  for (const t of tries) {
    try { return await t.run(); } catch (e: any) {
      problems.push(`${t.name}: ${e?.message ?? e}`);
      console.warn('[ai]', problems[problems.length - 1]);
    }
  }
  throw new HttpError(502, `The document could not be generated. ${problems.join(' · ')}`);
}
