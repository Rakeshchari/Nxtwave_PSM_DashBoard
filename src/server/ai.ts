/**
 * Writes text with an AI model: Gemini first, Mistral as the backup.
 * GEMINI_API_KEY / MISTRAL_API_KEY may hold several keys separated by commas.
 * Requests are spread over the keys of a provider (each request starts at the next key, so requests running at the same time
 * use different keys). A key that is rate limited or overloaded rests for a minute and is tried last until then; a rejected key
 * rests for ten. Gemini keys come first, Mistral keys are the backup.
 * Keys stay on the server and are never part of an error message or a log line.
 */
import crypto from 'node:crypto';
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

const BUSY_MS = 60_000, REJECTED_MS = 10 * 60_000;
const g = globalThis as unknown as { __psmAiRest?: Map<string, number>; __psmAiTurn?: Record<string, number> };
const resting = (g.__psmAiRest ??= new Map<string, number>()), turn = (g.__psmAiTurn ??= {});
/** Only a short fingerprint of a key is kept, never the key. */
const idOf = (provider: string, key: string) => provider + ':' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 10);
export const resetAiKeyState = () => { resting.clear(); for (const k of Object.keys(turn)) delete turn[k]; };

/** This provider's keys, starting at the next one in turn. */
function order(provider: string, all: string[]) {
  const start = all.length ? (turn[provider] = (turn[provider] ?? -1) + 1) % all.length : 0;
  const keyed = all.map((key, i) => ({ key, n: i + 1, id: idOf(provider, key) }));
  const list = keyed.map((_, i) => keyed[(start + i) % keyed.length]);
  return list.map((k) => ({ ...k, label: all.length > 1 ? `${provider} key ${k.n}` : provider }));
}

/** Rest a key after a failure that is the key's (or the provider's) problem, not the request's. */
function rest(id: string, message: string) {
  if (/^(401|403)\b/.test(message)) resting.set(id, Date.now() + REJECTED_MS);
  else if (/^(429|500|502|503|504)\b|quota|rate limit|overload|high demand|exhausted/i.test(message)) resting.set(id, Date.now() + BUSY_MS);
}

export async function generateText(system: string, input: string, f: Fetch = fetch): Promise<Generated> {
  const all = [
    ...order('Gemini', keys(env.geminiApiKey)).map((k) => ({ name: k.label, id: k.id, run: () => gemini(f, k.key, system, input) })),
    ...order('Mistral', keys(env.mistralApiKey)).map((k) => ({ name: k.label, id: k.id, run: () => mistral(f, k.key, system, input) })),
  ];
  // keys that are resting come last (the soonest to wake first), whichever provider they belong to
  const now = Date.now();
  const tries = [...all.filter((t) => (resting.get(t.id) ?? 0) <= now), ...all.filter((t) => (resting.get(t.id) ?? 0) > now).sort((a, b) => resting.get(a.id)! - resting.get(b.id)!)];
  if (!tries.length) throw badRequest('No AI key is set. Add GEMINI_API_KEY (and optionally MISTRAL_API_KEY) to the server settings.');
  const problems: string[] = [];
  for (const t of tries) {
    try { return await t.run(); } catch (e: any) {
      rest(t.id, String(e?.message ?? e));
      problems.push(`${t.name}: ${e?.message ?? e}`);
      console.warn('[ai]', problems[problems.length - 1]);
    }
  }
  throw new HttpError(502, `The document could not be generated. ${problems.join(' · ')}`);
}
