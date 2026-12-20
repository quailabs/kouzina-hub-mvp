// IA con la clave del propio restaurante: Claude (Anthropic), OpenAI o Gemini.
// La clave se guarda aparte del estado (nunca se difunde a las tablets ni a la carta)
// y solo se usa desde el servidor. Sin clave se usa Workers AI si está disponible.

export const AI_PROVIDERS = {
  anthropic: { label:'Claude (Anthropic)', defaultModel:'claude-sonnet-5-5', keyHint:'sk-ant-…', keyUrl:'https://console.anthropic.com/settings/keys' },
  openai:    { label:'OpenAI (ChatGPT)',   defaultModel:'gpt-6.2-sol',       keyHint:'sk-…',     keyUrl:'https://platform.openai.com/api-keys' },
  gemini:    { label:'Google Gemini',      defaultModel:'gemini-3.8-flash',  keyHint:'AIza…',    keyUrl:'https://aistudio.google.com/apikey' }
};
export const WORKERS_AI_MODEL = '@cf/qwen/qwen3.8-27b';
const STORAGE_KEY = 'aiConfig';

export function sanitizeAiConfig(input, previous = {}) {
  const provider = AI_PROVIDERS[input?.provider] ? input.provider : '';
  if (!provider || input?.clear === true) return null;
  const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim().slice(0, 400) : (previous.provider === provider ? previous.apiKey : '');
  if (!apiKey) return null;
  const model = String(input.model || '').trim().replace(/[^\w.\-:/]/g, '').slice(0, 80) || AI_PROVIDERS[provider].defaultModel;
  return { provider, model, apiKey, updatedAt: Date.now() };
}
export function publicAiConfig(cfg, env = {}) {
  return { provider: cfg?.provider || '', model: cfg?.model || '', keySet: Boolean(cfg?.apiKey),
    keyEnd: cfg?.apiKey ? cfg.apiKey.slice(-4) : '', workersAi: Boolean(env.AI),
    providers: Object.fromEntries(Object.entries(AI_PROVIDERS).map(([k, v]) => [k, { label:v.label, defaultModel:v.defaultModel, keyHint:v.keyHint, keyUrl:v.keyUrl }])) };
}
export async function loadAiConfig(storage) { return (await storage.get(STORAGE_KEY)) || null; }
export async function saveAiConfig(storage, cfg) { await storage.put(STORAGE_KEY, cfg || null); }

function providerError(provider, status, data) {
  const msg = data?.error?.message || data?.error?.status || data?.message || '';
  if (status === 401 || status === 403) return `La clave de ${AI_PROVIDERS[provider].label} no es válida o no tiene permiso${msg ? ': ' + msg : ''}.`;
  if (status === 404) return `El modelo no existe en ${AI_PROVIDERS[provider].label}${msg ? ': ' + msg : ''}. Revisa el nombre del modelo en Configuración → IA.`;
  if (status === 429) return `${AI_PROVIDERS[provider].label} ha rechazado la petición por límite de uso o saldo${msg ? ': ' + msg : ''}.`;
  return `${AI_PROVIDERS[provider].label} devolvió el error ${status}${msg ? ': ' + msg : ''}.`;
}

// Una llamada: instrucciones + texto + (opcional) una imagen en base64. Devuelve el texto de la respuesta.
export async function aiComplete({ cfg, env = {}, fetchImpl = env.AI_FETCH || fetch, system, text, image, mimeType = 'image/jpeg', json = false, maxTokens = 2000 }) {
  const sys = json ? `${system}\nResponde exclusivamente con un objeto JSON válido, sin texto antes ni después.` : system;
  if (cfg?.apiKey) {
    const { provider, model, apiKey } = cfg;
    let url, headers, body, pick;
    if (provider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages';
      headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
      const content = [...(image ? [{ type:'image', source:{ type:'base64', media_type:mimeType, data:image } }] : []), { type:'text', text }];
      body = { model, max_tokens: maxTokens, system: sys, messages: [{ role:'user', content }] };
      pick = d => (d.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    } else if (provider === 'openai') {
      url = 'https://api.openai.com/v1/chat/completions';
      headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
      const content = [{ type:'text', text }, ...(image ? [{ type:'image_url', image_url:{ url:`data:${mimeType};base64,${image}` } }] : [])];
      body = { model, max_completion_tokens: maxTokens, messages: [{ role:'system', content: sys }, { role:'user', content }], ...(json ? { response_format:{ type:'json_object' } } : {}) };
      pick = d => d.choices?.[0]?.message?.content || '';
    } else if (provider === 'gemini') {
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      headers = { 'x-goog-api-key': apiKey, 'content-type': 'application/json' };
      const parts = [...(image ? [{ inline_data:{ mime_type:mimeType, data:image } }] : []), { text }];
      body = { systemInstruction:{ parts:[{ text: sys }] }, contents:[{ role:'user', parts }], generationConfig:{ maxOutputTokens: maxTokens, temperature: 0.1, ...(json ? { responseMimeType:'application/json' } : {}) } };
      pick = d => (d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
    } else throw new Error('Proveedor de IA desconocido');
    const res = await fetchImpl(url, { method:'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(providerError(provider, res.status, data));
    return { text: String(pick(data) || '').trim(), model: `${provider}:${model}` };
  }
  if (!env.AI) throw new Error('No hay IA configurada. En Configuración → IA, pon una clave de Claude, OpenAI o Gemini.');
  const content = image ? [{ type:'text', text }, { type:'image_url', image_url:{ url:`data:${mimeType};base64,${image}` } }] : text;
  const out = await env.AI.run(WORKERS_AI_MODEL, { messages:[{ role:'system', content: sys }, { role:'user', content }], ...(json ? { response_format:{ type:'json_object' } } : {}), max_completion_tokens: maxTokens, temperature: 0.1, reasoning_effort:'medium' });
  return { text: String(out.choices?.[0]?.message?.content || out.response || '').trim(), model: WORKERS_AI_MODEL };
}

export function parseJsonLoose(raw) {
  const m = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').match(/\{[\s\S]*\}/);
  if (!m) return null; try { const v = JSON.parse(m[0]); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (_) { return null; }
}
