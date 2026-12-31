/**
 * A small web page to try live updates and pushes. Not part of the app.
 * Run it with `npm run test-page` and open http://localhost:4200.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const PORT = 4200;
const { env } = process;

/** Public by design: a browser needs them, so every visitor can see them. */
const settings = {
  api: `http://localhost:${env.PORT || 3000}`,
  vapidKey: env.FIREBASE_WEB_PUSH_KEY ?? '',
  firebase: {
    apiKey: env.FIREBASE_WEB_API_KEY ?? '',
    projectId: env.FIREBASE_WEB_PROJECT_ID ?? '',
    messagingSenderId: env.FIREBASE_WEB_SENDER_ID ?? '',
    appId: env.FIREBASE_WEB_APP_ID ?? '',
  },
};

const read = (name: string) =>
  readFileSync(join(import.meta.dirname, name), 'utf8');
const socketIo = join(
  createRequire(import.meta.url).resolve('socket.io-client/package.json'),
  '../dist/socket.io.esm.min.js',
);

const JS = 'text/javascript; charset=utf-8';
const files: Record<string, { type: string; text: () => string }> = {
  '/': { type: 'text/html; charset=utf-8', text: () => read('index.html') },
  '/page.js': { type: JS, text: () => read('page.js') },
  '/settings.js': {
    type: JS,
    text: () => `self.settings = ${JSON.stringify(settings)};`,
  },
  // Firebase looks for exactly this name, at the top of the website.
  '/firebase-messaging-sw.js': {
    type: JS,
    text: () => read('firebase-messaging-sw.js'),
  },
  '/socket.io.js': { type: JS, text: () => readFileSync(socketIo, 'utf8') },
};

createServer(({ url = '/' }, response) => {
  const file = files[new URL(url, 'http://localhost').pathname];
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' })
    .end(file.text());
}).listen(PORT, 'localhost', () => {
  console.log(`Test page: http://localhost:${PORT}`);
});
