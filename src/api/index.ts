import { Router } from 'express';
import authRoutes from './routes/auth';
import notesRoutes from './routes/notes';
import tasksRoutes from './routes/tasks';
import habitsRoutes from './routes/habits';
import journalRoutes from './routes/journal';
import goalsRoutes from './routes/goals';
import timeRoutes from './routes/timeLogs';
import teamRoutes from './routes/team';
import paymentRoutes from './routes/payment';
import adminRoutes from './routes/admin';
import boardRoutes from './routes/boards';
import projectsRoutes from './routes/projects';
import statsRoutes from './routes/stats';
import aiRoutes from './routes/ai';
import timeBlocksRoutes from './routes/timeBlocks';

const router = Router();

router.get('/health', (_req, res) => res.json({ status: 'ok' }));

router.use('/auth', authRoutes);
router.use('/notes', notesRoutes);
router.use('/tasks', tasksRoutes);
router.use('/habits', habitsRoutes);
router.use('/journal', journalRoutes);
router.use('/goals', goalsRoutes);
router.use('/time', timeRoutes);
router.use('/team', teamRoutes);
router.use('/payment', paymentRoutes);
router.use('/admin', adminRoutes);
router.use('/boards', boardRoutes);
router.use('/projects', projectsRoutes);
router.use('/stats', statsRoutes);
router.use('/ai', aiRoutes);
router.use('/time-blocks', timeBlocksRoutes);

export default router;
