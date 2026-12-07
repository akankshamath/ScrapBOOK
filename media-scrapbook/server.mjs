import { createServer } from 'node:http';
import { createScrapbookHandler } from './http.mjs';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3037);
const server = createServer(createScrapbookHandler({
  databaseURL: process.env.DATABASE_URL,
  clerk: {
    publishableKey: process.env.CLERK_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    secretKey: process.env.CLERK_SECRET_KEY,
    ownerId: process.env.CLERK_OWNER_USER_ID,
  },
}));

server.listen(port, host, () => {
  console.log(`Scrapbook running at http://${host}:${server.address().port}`);
});
