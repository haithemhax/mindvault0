import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';

const router = Router();
router.use(requireAuth, requirePlan('PRO'));

async function assertBoardAccess(boardId: string, userId: string, enterpriseId?: string) {
  const board = await prisma.board.findFirst({
    where: {
      id: boardId,
      OR: [{ creatorId: userId }, { members: { has: userId } }, ...(enterpriseId ? [{ enterpriseId }] : [])],
    },
  });
  return board;
}

router.get('/', async (req, res) => {
  const u = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { enterpriseId: true },
  });
  const boards = await prisma.board.findMany({
    where: {
      OR: [
        { creatorId: req.user!.userId, isPersonal: true },
        ...(u?.enterpriseId ? [{ enterpriseId: u.enterpriseId }] : []),
      ],
    },
    include: {
      lists: { include: { cards: { include: { checkItems: true } } }, orderBy: { position: 'asc' } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  res.json({ boards });
});

router.post('/', async (req, res) => {
  const { title, description, color, isPersonal = true, enterpriseId: entFromBody } = req.body;
  const u = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { enterpriseId: true },
  });
  const board = await prisma.board.create({
    data: {
      title,
      description,
      color: color ?? '#6366F1',
      creatorId: req.user!.userId,
      isPersonal,
      enterpriseId: isPersonal ? null : entFromBody ?? u?.enterpriseId,
      members: [req.user!.userId],
      lists: {
        create: [
          { title: 'To do', position: 0 },
          { title: 'Doing', position: 1 },
          { title: 'Done', position: 2 },
        ],
      },
    },
    include: { lists: { include: { cards: true } } },
  });
  res.status(201).json({ board });
});

router.get('/:id', async (req, res) => {
  const u = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { enterpriseId: true },
  });
  const board = await prisma.board.findFirst({
    where: {
      id: req.params.id,
      OR: [
        { creatorId: req.user!.userId },
        { members: { has: req.user!.userId } },
        ...(u?.enterpriseId ? [{ enterpriseId: u.enterpriseId }] : []),
      ],
    },
    include: {
      lists: {
        orderBy: { position: 'asc' },
        include: { cards: { include: { checkItems: true }, orderBy: { position: 'asc' } } },
      },
    },
  });
  if (!board) return res.status(404).json({ error: 'Board not found' });
  res.json({ board });
});

router.put('/:id', async (req, res) => {
  const board = await assertBoardAccess(req.params.id, req.user!.userId, req.user!.enterpriseId);
  if (!board) return res.status(404).json({ error: 'Board not found' });
  const { title, description, color, members } = req.body;
  const updated = await prisma.board.update({
    where: { id: board.id },
    data: { title, description, color, members },
  });
  res.json({ board: updated });
});

router.delete('/:id', async (req, res) => {
  const board = await prisma.board.findFirst({
    where: { id: req.params.id, creatorId: req.user!.userId },
  });
  if (!board) return res.status(404).json({ error: 'Board not found' });
  await prisma.board.delete({ where: { id: board.id } });
  res.json({ success: true });
});

router.post('/:id/lists', async (req, res) => {
  const board = await assertBoardAccess(req.params.id, req.user!.userId, req.user!.enterpriseId);
  if (!board) return res.status(404).json({ error: 'Board not found' });
  const count = await prisma.boardList.count({ where: { boardId: board.id } });
  const { title } = req.body as { title: string };
  const list = await prisma.boardList.create({
    data: { boardId: board.id, title, position: count },
  });
  res.status(201).json({ list });
});

router.put('/lists/:listId', async (req, res) => {
  const list = await prisma.boardList.findFirst({
    where: { id: req.params.listId },
    include: { board: true },
  });
  if (!list) return res.status(404).json({ error: 'Not found' });
  await assertBoardAccess(list.boardId, req.user!.userId, req.user!.enterpriseId);
  const { title, position } = req.body;
  const updated = await prisma.boardList.update({
    where: { id: list.id },
    data: { title, position },
  });
  res.json({ list: updated });
});

router.post('/lists/:listId/cards', async (req, res) => {
  const list = await prisma.boardList.findFirst({
    where: { id: req.params.listId },
    include: { board: true },
  });
  if (!list) return res.status(404).json({ error: 'Not found' });
  await assertBoardAccess(list.boardId, req.user!.userId, req.user!.enterpriseId);
  const count = await prisma.boardCard.count({ where: { listId: list.id } });
  const { title, description, priority, dueDate, labels } = req.body;
  const card = await prisma.boardCard.create({
    data: {
      listId: list.id,
      title,
      description,
      position: count,
      priority: priority ?? 'medium',
      dueDate: dueDate ? new Date(dueDate) : undefined,
      labels: labels ?? [],
    },
    include: { checkItems: true },
  });
  res.status(201).json({ card });
});

router.put('/cards/:id', async (req, res) => {
  const card = await prisma.boardCard.findFirst({
    where: { id: req.params.id },
    include: { list: { include: { board: true } } },
  });
  if (!card) return res.status(404).json({ error: 'Not found' });
  await assertBoardAccess(card.list.boardId, req.user!.userId, req.user!.enterpriseId);
  const { title, description, priority, dueDate, labels, assigneeId, checkItems } = req.body;
  const updated = await prisma.boardCard.update({
    where: { id: card.id },
    data: {
      title,
      description,
      priority,
      dueDate: dueDate ? new Date(dueDate) : undefined,
      labels,
      assigneeId,
      checkItems: checkItems
        ? {
            deleteMany: {},
            create: (checkItems as { text: string; checked?: boolean }[]).map((c) => ({
              text: c.text,
              checked: c.checked ?? false,
            })),
          }
        : undefined,
    },
    include: { checkItems: true },
  });
  res.json({ card: updated });
});

router.post('/move', async (req, res) => {
  const { cardId, targetListId, position } = req.body as {
    cardId: string;
    targetListId: string;
    position: number;
  };
  const card = await prisma.boardCard.findFirst({
    where: { id: cardId },
    include: { list: true },
  });
  if (!card) return res.status(404).json({ error: 'Card not found' });
  await assertBoardAccess(card.list.boardId, req.user!.userId, req.user!.enterpriseId);
  const targetList = await prisma.boardList.findFirst({
    where: { id: targetListId, boardId: card.list.boardId },
  });
  if (!targetList) return res.status(400).json({ error: 'Invalid list' });
  await prisma.boardCard.update({
    where: { id: cardId },
    data: { listId: targetListId, position },
  });
  res.json({ success: true });
});

router.delete('/cards/:id', async (req, res) => {
  const card = await prisma.boardCard.findFirst({
    where: { id: req.params.id },
    include: { list: true },
  });
  if (!card) return res.status(404).json({ error: 'Not found' });
  await assertBoardAccess(card.list.boardId, req.user!.userId, req.user!.enterpriseId);
  await prisma.boardCard.delete({ where: { id: card.id } });
  res.json({ success: true });
});

export default router;
