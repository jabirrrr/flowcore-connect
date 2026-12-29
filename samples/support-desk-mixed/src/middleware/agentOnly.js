import { fail } from '../utils/index.js';

export default function agentOnly(req, res, next) {
  if (req.get('x-agent-token') !== process.env.AGENT_TOKEN) fail('NOT_ALLOWED');
  next();
}
