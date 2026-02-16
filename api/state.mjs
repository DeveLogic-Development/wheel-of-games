import { getErrorMessage, getStatusCode, handleOptions, sendJson } from './_lib/http.mjs';
import { getState } from './_lib/room-store.mjs';

export default async function handler(req, res) {
  if (handleOptions(req, res)) {
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { message: 'Method not allowed.' });
    return;
  }

  try {
    const result = await getState({
      roomId: req.query.roomId,
      sessionId: req.query.sessionId,
    });

    sendJson(res, 200, result);
  } catch (error) {
    sendJson(res, getStatusCode(error), { message: getErrorMessage(error, 'State fetch failed.') });
  }
}
