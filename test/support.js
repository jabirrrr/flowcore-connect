import { createServer } from 'node:http';
import { once } from 'node:events';

/** Made of parts, so that no scanner takes it for a real one. */
export const KEY = ['fcapp', '_', 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9jK2mN5p'].join('');

export const ANSWER = {
  data: {
    application: {
      id: '6f1c2a52-7a3e-4b0a-9d5e-2f6f4c1b7a10',
      name: 'Salon Desk',
      environment: 'development',
    },
    manifest: { version: 1, changed: true },
    backend: { version: 1, changed: true },
  },
};

/** A stand-in for FlowCore that keeps every request, until the test ends. `answer` gets the response. */
export async function flowcore(
  context,
  answer = (response) => response.end(JSON.stringify(ANSWER)),
  port = 0,
) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { method, url, headers } = request;
    requests.push({ method, url, headers, body: body && JSON.parse(body) });
    answer(response, requests.length);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const close = async () => {
    if (!server.listening) return;
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };
  context.after(close);
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    requests,
    close,
  };
}

/** Waits until something is true, for 10 seconds at most. */
export async function waitUntil(done, what) {
  const end = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Waited too long for ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
