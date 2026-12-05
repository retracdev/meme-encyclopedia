// Every /api route is for the owner only while Meme Encyclopedia is "coming soon".
import { requireOwner } from '../../server/auth.js';
import { errorResponse } from '../../server/http.js';

export async function onRequest(context) {
  try {
    await requireOwner(context.request, context.env);
  } catch (error) {
    return errorResponse(error);
  }
  return context.next();
}
