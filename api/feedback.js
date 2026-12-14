
import { feedbackHandler } from '../backend/src/feedback.js';

export default async function handler(req, res) {
  return feedbackHandler(req, res);
}
