import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createEntriesHandler } from './entries.mjs';

const routes = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/journal.css', ['journal.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3037);
const handleEntries = createEntriesHandler(process.env.DATABASE_URL);
const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  if (path === '/api/entries') {
    await handleEntries(request, response);
    return;
  }
  const asset = routes.get(path);
  if (!asset) {
    response.writeHead(404).end('Not found');
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const [filename, contentType] = asset;
  try {
    const body = await readFile(new URL(`./dist/${filename}`, import.meta.url));
    response.writeHead(200, {
      'Content-Type': `${contentType}; charset=utf-8`,
      'Cache-Control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error);
    response.writeHead(500).end('Could not read scrapbook file');
  }
});

server.listen(port, host, () => {
  console.log(`Scrapbook running at http://${host}:${server.address().port}`);
});
