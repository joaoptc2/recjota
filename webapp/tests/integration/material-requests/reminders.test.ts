import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { materialRequestItems, materialRequests } from '@/server/db/schema';
import { remindMaterialRequests } from '@/server/modules/material-requests/reminders';
import { MaterialItemKind, MaterialItemStatus, RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { createMaterialRequest, createMaterialRequestItem } from '../../helpers/fase5';
import { mailsTo, useInlineMail } from '../../helpers/mail';

const DUE_ON = '2027-03-10';
/** 10:00 em São Paulo (fuso padrão do cliente da fábrica): depois das 09:00 de cada estágio. */
const at = (date: string) => new Date(`${date}T13:00:00Z`);
const TWO_DAYS_BEFORE = at('2027-03-08');
const DUE_DAY = at('2027-03-10');
const TWO_DAYS_AFTER = at('2027-03-12');

async function openRequestWithSender(
  attrs: { withSender?: boolean; dueOn?: string; state?: 'open' | 'draft' | 'canceled' } = {},
) {
  const client = await createClient({ timezone: 'America/Sao_Paulo' });
  const sender =
    attrs.withSender === false
      ? null
      : await createUser({ role: RoleName.ClientAdmin, clients: [client] });
  const request = await createMaterialRequest({
    clientId: client.id,
    state: attrs.state ?? 'open',
    dueOn: attrs.dueOn ?? DUE_ON,
  });
  const photo = await createMaterialRequestItem({ request, label: 'Fotos da fachada' });
  const text = await createMaterialRequestItem({
    request,
    label: 'Horário de atendimento',
    kind: MaterialItemKind.Text,
  });
  return { client, sender, request, photo, text };
}

async function stageOf(requestId: number): Promise<number | undefined> {
  const [row] = await getDb()
    .select({ stage: materialRequests.reminderStage })
    .from(materialRequests)
    .where(eq(materialRequests.id, requestId));
  return row?.stage;
}

describe('lembrar-pedidos (remindMaterialRequests)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('2 dias antes do prazo: um lembrete por pessoa que envia, com o que falta; a segunda passada não repete', async () => {
    const { sender, request } = await openRequestWithSender();
    const first = await remindMaterialRequests(TWO_DAYS_BEFORE);
    expect(first).toMatchObject({ reminded: 1, emails: 1, failed: 0, suspended: null });
    expect(await stageOf(request.id)).toBe(1);
    const mails = mailsTo(sender?.email ?? '');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain('Fotos da fachada');
    expect(mails[0]?.text).toContain('Horário de atendimento');

    const again = await remindMaterialRequests(TWO_DAYS_BEFORE);
    expect(again.reminded).toBe(0);
    expect(mailsTo(sender?.email ?? '')).toHaveLength(1);
  });

  it('no dia e 2 dias depois; antes das 09:00 locais e depois do dia de tolerância, nada', async () => {
    const { sender, request } = await openRequestWithSender();
    expect((await remindMaterialRequests(new Date('2027-03-08T11:30:00Z'))).reminded).toBe(0);
    await remindMaterialRequests(TWO_DAYS_BEFORE);
    await remindMaterialRequests(DUE_DAY);
    expect(await stageOf(request.id)).toBe(2);
    await remindMaterialRequests(TWO_DAYS_AFTER);
    expect(await stageOf(request.id)).toBe(3);
    expect(mailsTo(sender?.email ?? '')).toHaveLength(3);

    const late = await openRequestWithSender({ dueOn: '2027-03-01' });
    // 4 dias depois do prazo: o estágio "+2" começou há mais de 1 dia de tolerância.
    expect((await remindMaterialRequests(at('2027-03-05'))).reminded).toBe(0);
    expect(await stageOf(late.request.id)).toBe(0);
  });

  it('a rotina atrasada manda só o estágio mais adiantado já começado (não manda o de 2 dias antes no dia)', async () => {
    const { sender, request } = await openRequestWithSender();
    const result = await remindMaterialRequests(DUE_DAY);
    expect(result.reminded).toBe(1);
    expect(await stageOf(request.id)).toBe(2);
    expect(mailsTo(sender?.email ?? '')).toHaveLength(1);
  });

  it('tudo respondido: pula sem gastar o estágio; ninguém do cliente para avisar: pula', async () => {
    const answered = await openRequestWithSender();
    await getDb()
      .update(materialRequestItems)
      .set({ status: MaterialItemStatus.Sent })
      .where(eq(materialRequestItems.requestId, answered.request.id));
    const nobody = await openRequestWithSender({ withSender: false });

    const result = await remindMaterialRequests(TWO_DAYS_BEFORE);
    expect(result).toMatchObject({ reminded: 0, skipped: 2, failed: 0 });
    expect(await stageOf(answered.request.id)).toBe(0);
    expect(await stageOf(nobody.request.id)).toBe(0);
    expect(mailsTo(answered.sender?.email ?? '')).toHaveLength(0);
  });

  it('rascunho e cancelado não recebem lembrete', async () => {
    const draft = await openRequestWithSender({ state: 'draft' });
    const canceled = await openRequestWithSender({ state: 'canceled' });
    const result = await remindMaterialRequests(TWO_DAYS_BEFORE);
    expect(result.reminded).toBe(0);
    expect(mailsTo(draft.sender?.email ?? '')).toHaveLength(0);
    expect(mailsTo(canceled.sender?.email ?? '')).toHaveLength(0);
  });

  it('duas rotinas ao mesmo tempo: a reivindicação do estágio deixa um só lembrete', async () => {
    const { sender, request } = await openRequestWithSender();
    const [a, b] = await Promise.all([
      remindMaterialRequests(TWO_DAYS_BEFORE),
      remindMaterialRequests(TWO_DAYS_BEFORE),
    ]);
    expect(a.reminded + b.reminded).toBe(1);
    expect(a.failed + b.failed).toBe(0);
    expect(await stageOf(request.id)).toBe(1);
    expect(mailsTo(sender?.email ?? '')).toHaveLength(1);
  });
});
