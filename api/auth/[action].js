import { authHandler } from '../../backend/src/auth/http.js';

export default async function handler(req, res) {
  return authHandler(req, res);
}