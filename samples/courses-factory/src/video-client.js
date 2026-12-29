import { VIDEO_API } from './constants.js';
import { httpError } from './errors.js';

async function request(path, options = {}) {
  const response = await fetch(`${VIDEO_API}${path}`, {
    ...options,
    headers: { authorization: `bearer ${process.env.VIDEO_TOKEN}`, accept: 'application/json' },
  });
  if (!response.ok) throw httpError(502, 'VIDEO_SERVICE_FAILED', 'The video service did not answer');
  return response.json();
}

export function createVideoClient() {
  return {
    getVideo: (id) => request(`/videos/${id}`),
  };
}
