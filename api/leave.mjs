import { getErrorMessage, getStatusCode, handleOptions, readJsonBody, sendJson } from './_lib/http.mjs';
import { leaveBySessionId } from './_lib/room-store.mjs';

export default async function handler(req, res) {
  if (handleOptions(req, res)) {
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { message: 'Method not allowed.' });
    return;
  }

  try {
    const body = await readJsonBody(req);
    await leaveBySessionId(body.sessionId);

    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendJson(res, getStatusCode(error), { message: getErrorMessage(error, 'Leave failed.') });
  }
}
