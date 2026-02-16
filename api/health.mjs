import { handleOptions, sendJson } from './_lib/http.mjs';

export default async function handler(req, res) {
  if (handleOptions(req, res)) {
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { message: 'Method not allowed.' });
    return;
  }

  sendJson(res, 200, { status: 'ok' });
}
