import { createScrapbookHandler } from '../media-scrapbook/http.mjs';

export const config = { api: { bodyParser: false } };

export default createScrapbookHandler({
  hosted: true,
  databaseURL: process.env.DATABASE_URL,
  password: process.env.SCRAPBOOK_PASSWORD,
  clerk: {
    publishableKey: process.env.CLERK_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    secretKey: process.env.CLERK_SECRET_KEY,
    ownerId: process.env.CLERK_OWNER_USER_ID,
  },
});
