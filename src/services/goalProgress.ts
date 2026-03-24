import type { PrismaClient } from '@prisma/client';

/** Recompute goal.progress: linked tasks take priority; otherwise milestones. */
export async function syncGoalProgress(prisma: PrismaClient, goalId: string): Promise<void> {
  const tasks = await prisma.task.findMany({ where: { goalId } });
  if (tasks.length > 0) {
    const done = tasks.filter((t) => t.completed).length;
    const progress = Math.round((done / tasks.length) * 100);
    await prisma.goal.update({ where: { id: goalId }, data: { progress } });
    return;
  }
  const milestones = await prisma.milestone.findMany({ where: { goalId } });
  if (milestones.length > 0) {
    const done = milestones.filter((m) => m.completed).length;
    const progress = Math.round((done / milestones.length) * 100);
    await prisma.goal.update({ where: { id: goalId }, data: { progress } });
    return;
  }
  await prisma.goal.update({ where: { id: goalId }, data: { progress: 0 } });
}

export async function syncGoalsForTaskGoals(
  prisma: PrismaClient,
  previousGoalId: string | null | undefined,
  nextGoalId: string | null | undefined,
): Promise<void> {
  const ids = new Set<string>();
  if (previousGoalId) ids.add(previousGoalId);
  if (nextGoalId) ids.add(nextGoalId);
  for (const id of ids) await syncGoalProgress(prisma, id);
}
