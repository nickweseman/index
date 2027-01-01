// A minimal MCP client (Streamable HTTP). It can only list tools and call the ones that pass the read-only gate.
import { isReadTool } from './adapters.js';
import { SourceError } from './normalize.js';

const PROTOCOL = '2025-06-18';

function parseBody(text, type) {
  if (!type.includes('text/event-stream')) return JSON.parse(text);
  const messages = text
    .split(/\r?\n\r?\n/)
    .map((event) => event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n'))
    .filter(Boolean)
    .map((data) => JSON.parse(data));
  return messages.find((m) => m.result !== undefined || m.error !== undefined);
}

export function createClient({ url, token, fetchFn, signal, stateless = false }) {
  let sessionId = null;
  let opening = null;
  let version = null;
  let isStateless = stateless;
  let nextId = 1;

  async function post(message) {
    let res;
    let text;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        redirect: 'manual', // never carry the token to another address
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(version ? { 'MCP-Protocol-Version': version } : {}),
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      });
      text = await res.text();
    } catch (err) {
      if (err instanceof SourceError) throw err;
      if (signal?.aborted || err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new SourceError('unreachable', 'timed out');
      throw new SourceError('unreachable', 'no connection');
    }
    if (res.status === 401 || res.status === 403) throw new SourceError('unauthorized', `it refused the token (HTTP ${res.status})`);
    if (res.status >= 300 && res.status < 400) throw new SourceError('unauthorized', 'its /mcp is behind a login page');
    if (res.status >= 500) throw new SourceError('unreachable', `HTTP ${res.status}`);
    if (!res.ok) throw Object.assign(new SourceError('error', `HTTP ${res.status}`), { http: res.status });
    return { res, text };
  }

  async function open() {
    const { res, text } = await post({
      id: nextId++,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'index-search', version: '1.0.0' } },
    });
    version = parseBody(text, res.headers.get('content-type') ?? '')?.result?.protocolVersion ?? null;
    sessionId = res.headers.get('mcp-session-id');
    isStateless = !sessionId;
    if (sessionId) await post({ method: 'notifications/initialized' });
  }

  async function request(method, params, retry = true) {
    if (!isStateless || opening) await (opening ??= open());
    const wasStateless = !opening;
    let reply;
    try {
      const { res, text } = await post({ id: nextId++, method, params });
      reply = parseBody(text, res.headers.get('content-type') ?? '');
    } catch (err) {
      // The server started to require a session since it was last inspected.
      if (wasStateless && retry && (err.http === 400 || err.http === 404)) {
        opening ??= open();
        return request(method, params, false);
      }
      if (err instanceof SourceError) throw err;
      throw new SourceError('error', 'it did not answer with valid MCP');
    }
    if (reply?.error) throw new SourceError('error', `it said: ${String(reply.error.message ?? 'error').slice(0, 120)}`);
    if (reply?.result === undefined) throw new SourceError('error', 'it did not answer with valid MCP');
    return reply.result;
  }

  return {
    async listTools() {
      const tools = [];
      let cursor;
      for (let page = 0; page < 5; page++) {
        const result = await request('tools/list', cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result.tools) ? result.tools : []));
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    callTool(tool, args) {
      if (!isReadTool(tool)) throw new SourceError('error', `refused to call ${tool?.name}: it is not a read-only tool`);
      return request('tools/call', { name: tool.name, arguments: args });
    },
    get stateless() {
      return isStateless;
    },
  };
}
