import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  briefs,
  calendarEvents,
  campaigns,
  clients,
  posts,
  tasks,
  users,
} from '@/server/db/schema';
import { createBrief } from '@/server/modules/briefs/actions/save-brief';
import { createCalendarEvent } from '@/server/modules/calendar-events/actions/save-event';
import { createCampaign } from '@/server/modules/campaigns/actions/save-campaign';
import { createTask } from '@/server/modules/tasks/actions/create-task';
import { moveTask } from '@/server/modules/tasks/actions/move-task';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createCampaign as createCampaignRow,
  createClient,
  createPost,
  createTask as createTaskRow,
  createUser,
} from '../../helpers/factories';

/**
 * Tabelas de tarefas, campanhas, briefings e eventos (POSTS-100, POSTS-110,
 * POSTS-114, POSTS-118; models POSTS-101, POSTS-111, POSTS-119): colunas,
 * padrões e índices da migration do Laravel, o "null on delete" das
 * referências à campanha, e que nenhuma delas é auditada (os models do
 * Laravel não têm `LogsActivity`).
 */

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

async function indexes(table: string): Promise<string[]> {
  const result = await getDb().execute<{ indexdef: string }>(
    sql`select indexdef from pg_indexes where schemaname = 'public' and tablename = ${table}`,
  );
  return result.rows.map((row) => row.indexdef.replace(/^.* USING btree /, ''));
}

async function defaults(table: string): Promise<Record<string, string | null>> {
  const result = await getDb().execute<{ column_name: string; column_default: string | null }>(
    sql`select column_name, column_default from information_schema.columns where table_name = ${table}`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.column_name, row.column_default]));
}

describe('colunas, padrões e índices', () => {
  it('tasks: prioridade "normal" e situação "todo" por padrão; índices (client_id, status) e (assignee_id, due_at)', async () => {
    const columns = await defaults('tasks');
    expect(Object.keys(columns).sort()).toEqual(
      [
        'id',
        'ulid',
        'client_id',
        'title',
        'description',
        'assignee_id',
        'created_by',
        'due_at',
        'priority',
        'status',
        'checklist',
        'related_post_id',
        'related_campaign_id',
        'completed_at',
        'created_at',
        'updated_at',
        'deleted_at',
      ].sort(),
    );
    expect(columns.priority).toContain("'normal'");
    expect(columns.status).toContain("'todo'");
    const list = await indexes('tasks');
    expect(list).toContain('(client_id, status)');
    expect(list).toContain('(assignee_id, due_at)');
    expect(list).toContain('(status)');
  });

  it('campaigns: cor padrão #6366F1; índice (client_id, starts_at)', async () => {
    expect((await defaults('campaigns')).color).toContain("'#6366F1'");
    expect(await indexes('campaigns')).toContain('(client_id, starts_at)');
  });

  it('briefs: situação "draft" por padrão; índices (client_id, status) e (status)', async () => {
    expect((await defaults('briefs')).status).toContain("'draft'");
    const list = await indexes('briefs');
    expect(list).toContain('(client_id, status)');
    expect(list).toContain('(status)');
  });

  it('calendar_events: tipo "custom", all_day e is_suggestion falsos por padrão; índice (client_id, starts_at)', async () => {
    const columns = await defaults('calendar_events');
    expect(columns.type).toContain("'custom'");
    expect(columns.all_day).toBe('false');
    expect(columns.is_suggestion).toBe('false');
    expect(await indexes('calendar_events')).toContain('(client_id, starts_at)');
  });
});

describe('referências e auditoria', () => {
  it('apagar a campanha deixa posts e tarefas sem campanha (null on delete, POSTS-111)', async () => {
    const client = await createClient();
    const campaign = await createCampaignRow({ clientId: client.id });
    const post = await createPost({ clientId: client.id, campaignId: campaign.id });
    const task = await createTaskRow({ clientId: client.id, relatedCampaignId: campaign.id });
    await getDb().delete(campaigns).where(eq(campaigns.id, campaign.id));
    const [postRow] = await getDb().select().from(posts).where(eq(posts.id, post.id));
    const [taskRow] = await getDb().select().from(tasks).where(eq(tasks.id, task.id));
    expect(postRow?.campaignId).toBeNull();
    expect(taskRow?.relatedCampaignId).toBeNull();
  });

  it('tarefas: apagar o cliente apaga as tarefas (cascade); apagar o usuário ou o post só desvincula (set null, POSTS-100)', async () => {
    const db = getDb();
    const client = await createClient();
    const other = await createClient();
    const assignee = await createUser({ role: RoleName.Criador, clients: [client] });
    const author = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id });
    const task = await createTaskRow({
      clientId: client.id,
      assigneeId: assignee.id,
      createdBy: author.id,
      relatedPostId: post.id,
    });
    const kept = await createTaskRow({ clientId: other.id, createdBy: author.id });

    await db.delete(users).where(eq(users.id, assignee.id));
    await db.delete(users).where(eq(users.id, author.id));
    await db.delete(posts).where(eq(posts.id, post.id));
    const [unlinked] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(unlinked).toMatchObject({ assigneeId: null, createdBy: null, relatedPostId: null });

    await db.delete(clients).where(eq(clients.id, client.id));
    expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toEqual([]);
    // As tarefas de outro cliente ficam (só sem autoria).
    const [otherTask] = await db.select().from(tasks).where(eq(tasks.id, kept.id));
    expect(otherTask?.createdBy).toBeNull();
  });

  it('criar e mover tarefa, criar campanha, briefing e evento não gravam auditoria (POSTS-101)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);
    const task = await createTask(ctx, { clientUlid: client.ulid, title: 'x' });
    await moveTask(ctx, { taskUlid: task.ulid, status: 'done' });
    await createCampaign(ctx, { clientUlid: client.ulid, name: 'x' });
    await createBrief(ctx, { clientUlid: client.ulid, title: 'x' });
    await createCalendarEvent(ctx, { clientUlid: client.ulid, title: 'x', date: '2026-03-10' });
    expect(await getDb().select().from(activityLog)).toEqual([]);
    expect(await getDb().select().from(briefs)).toHaveLength(1);
    expect(await getDb().select().from(calendarEvents)).toHaveLength(1);
  });
});
