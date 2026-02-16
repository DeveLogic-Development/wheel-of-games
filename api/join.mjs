import { getErrorMessage, getStatusCode, handleOptions, readJsonBody, sendJson } from './_lib/http.mjs';
import { joinRoom } from './_lib/room-store.mjs';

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
    const result = await joinRoom({
      roomId: body.roomId,
      name: body.name,
      browserId: body.browserId,
    });

    sendJson(res, 200, result);
  } catch (error) {
    sendJson(res, getStatusCode(error), { message: getErrorMessage(error, 'Join failed.') });
  }
}
