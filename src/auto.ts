/**
 * Connects an Express app by itself: import 'flowcore-connect/auto' at the top of its start file.
 *
 * Node.js reports each server that begins to listen, and an Express app is the function that answers its
 * requests. So nothing of Express or of the app has to be changed. Node.js calls this channel experimental;
 * where it is missing, FlowCore.connect(app) does the same by hand.
 *
 * A key belongs to one app, so only the first one of a process is connected.
 *
 * With FLOWCORE_PREVIEW=1, it prints what it would send and sends nothing.
 */
import { subscribe } from 'node:diagnostics_channel';
import { Server as HttpServer } from 'node:http';
import { Server as HttpsServer } from 'node:https';
import { isExpressApp } from './express.js';
import { FlowCore } from './index.js';
import { reasonIn, writeLine } from './log.js';

let connected: unknown;
let told = false;

function connectFirst(app: unknown): void {
  if (!app || app === connected) return;
  if (connected) {
    if (!told) {
      writeLine(
        'Only the first Express app in this process is connected. Give another one a key of its own and call connect(app).',
      );
    }
    told = true;
    return;
  }
  connected = app;
  const flowcore = new FlowCore();
  if (process.env.FLOWCORE_PREVIEW) console.log(JSON.stringify(flowcore.preview(app), null, 2));
  else void flowcore.connect(app);
}

subscribe('tracing:net.server.listen:asyncStart', (message) => {
  const { server } = message as { server?: unknown };
  if (!(server instanceof HttpServer || server instanceof HttpsServer)) return;
  // Not before it listens: until then, the app can still add routes.
  server.once('listening', () => {
    try {
      connectFirst(server.listeners('request').find(isExpressApp));
    } catch (error) {
      writeLine(`Nothing was sent: ${reasonIn(error)}. Your app isn't affected.`);
    }
  });
});
