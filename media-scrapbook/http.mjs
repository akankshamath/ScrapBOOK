import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createClerkClient } from '@clerk/backend';
import { createEntriesHandler } from './entries.mjs';

const assets = new Map([
  ['index.html', 'text/html'],
  ['styles.css', 'text/css'],
  ['journal.css', 'text/css'],
  ['app.js', 'text/javascript'],
]);

function digest(value) {
  return createHash('sha256').update(value).digest();
}

export function createScrapbookHandler({ databaseURL, hosted = false, password, clerk = {} }) {
  const entries = createEntriesHandler(databaseURL, { hosted });
  const accountJournals = new Map();
  const { publishableKey, secretKey, ownerId } = clerk;
  const clerkEnabled = Boolean(publishableKey || secretKey || ownerId);
  const clerkClient = publishableKey && secretKey && /^user_[a-z0-9]+$/i.test(ownerId ?? '')
    ? createClerkClient({ publishableKey, secretKey })
    : null;
  const expected = hosted && password
    ? digest(Buffer.from(`scrapbook:${password}`))
    : null;

  return async function handleScrapbook(request, response) {
    if (hosted || clerkEnabled) response.setHeader('Cache-Control', 'private, no-store');
    if (hosted && !clerkEnabled) {
      response.setHeader('Cache-Control', 'private, no-store');
      if (!expected) return response.writeHead(503).end('Set SCRAPBOOK_PASSWORD in Vercel.');
      const match = /^Basic ([a-z0-9+/=]+)$/i.exec(request.headers.authorization ?? '');
      if (!match || !timingSafeEqual(expected, digest(Buffer.from(match[1], 'base64')))) {
        return response.writeHead(401, {
          'WWW-Authenticate': 'Basic realm="Scrapbook", charset="UTF-8"',
        }).end('Sign in to your scrapbook.');
      }
    }

    const url = new URL(request.url, 'http://localhost');
    const route = hosted ? url.searchParams.get('route') : null;
    if (route === 'auth-config' || url.pathname === '/api/auth-config') {
      return response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ enabled: clerkEnabled, publishableKey: clerkClient ? publishableKey : null }));
    }
    const isLookup = url.pathname === '/api/lookup';
    const isRecommendations = url.pathname === '/api/recommendations';
    const isCovers = url.pathname === '/api/entry-covers';
    if (isLookup || isRecommendations || isCovers || route === 'entries' || url.pathname === '/api/entries') {
      let handleEntries = entries;
      if (clerkEnabled) {
        if (!clerkClient) return response.writeHead(503).end('Clerk is not configured.');
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')) return response.writeHead(401).end('Sign in first.');

        try {
          const origin = new URL(`${hosted ? 'https' : 'http'}://${request.headers.host}`).origin;
          const authRequest = new Request(new URL('/api/entries', origin), { headers: { authorization } });
          const state = await clerkClient.authenticateRequest(authRequest, {
            acceptsToken: 'session_token',
            authorizedParties: [origin],
          });
          if (!state.isAuthenticated) return response.writeHead(401).end('Sign in first.');
          const { userId } = state.toAuth();
          if (!userId) return response.writeHead(401).end('Sign in first.');
          if (userId === ownerId) {
            response.setHeader('X-Scrapbook-Legacy-Owner', '1');
          } else {
            const namespace = `journal_${digest(userId).toString('hex').slice(0, 48)}`;
            if (!accountJournals.has(namespace)) {
              if (accountJournals.size >= 100) accountJournals.delete(accountJournals.keys().next().value);
              accountJournals.set(namespace, createEntriesHandler(databaseURL, { hosted, namespace }));
            }
            handleEntries = accountJournals.get(namespace);
          }
        } catch {
          return response.writeHead(401).end('Could not verify your session.');
        }
      }
      return handleEntries(request, response, { lookup: isLookup, recommendations: isRecommendations, covers: isCovers });
    }

    const filename = route ?? (url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!assets.has(filename)) return response.writeHead(404).end('Not found');
    if (!['GET', 'HEAD'].includes(request.method)) {
      return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    }

    try {
      const body = await readFile(new URL(`./dist/${filename}`, import.meta.url));
      response.writeHead(200, {
        'Content-Type': `${assets.get(filename)}; charset=utf-8`,
        'Cache-Control': hosted ? 'private, no-store' : 'no-cache',
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch {
      response.writeHead(500).end('Could not read scrapbook file');
    }
  };
}
