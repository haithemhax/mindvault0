import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';
import { replyProductivityChat, type ChatTurn } from '../../services/productivityChat';

const router = Router();
router.use(requireAuth);

router.post('/chat', requirePlan('PRO'), async (req, res) => {
  const body = req.body as { messages?: unknown };
  const raw = body.messages;
  if (!Array.isArray(raw) || raw.length === 0) {
    return res.status(400).json({ error: 'messages must be a non-empty array of { role, content }' });
  }

  const messages: ChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const role = o.role === 'user' || o.role === 'assistant' ? o.role : null;
    const content = typeof o.content === 'string' ? o.content : null;
    if (role && content !== null) messages.push({ role, content });
  }

  try {
    const reply = await replyProductivityChat(messages);
    res.json({ reply });
  } catch (e) {
    console.error('[ai/chat]', e);
    const message = e instanceof Error ? e.message : 'Chat failed';
    const status = /not configured|not set/i.test(message) ? 503 : 500;
    return res.status(status).json({ error: message });
  }
});

export default router;
