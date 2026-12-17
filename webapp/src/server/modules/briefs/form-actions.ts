import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { withPanelNotice } from '@/shared/panel-notices';
import { BRIEF_ROUTES } from '@/shared/planning-view';
import { briefStatusMessage, briefUnchangedMessage } from '@/shared/rules/briefs';
import { BRIEF_FORM_FIELDS } from '@/shared/schemas/briefs';
import { changeBriefStatus, createBrief } from './actions/save-brief';

/** Funções prontas para as Server Actions de briefings (retorno em pt-BR, nunca erro 500). */

const FIELDS = Object.values(BRIEF_FORM_FIELDS);

export async function createBriefAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const { clientUlid } = await createBrief(ctx, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(BRIEF_ROUTES.list({ cliente: clientUlid }), 'briefing-criado'),
    };
  } catch (error) {
    const values: Record<string, string> = {};
    for (const name of FIELDS) {
      values[name] = fields[name] ?? '';
    }
    return actionFailure(error, { values });
  }
}

export async function changeBriefStatusAction(
  briefUlid: unknown,
  status: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const { brief, unchanged } = await changeBriefStatus(ctx, { briefUlid, status });
    return {
      ok: true,
      message: unchanged
        ? briefUnchangedMessage(brief.title, brief.status)
        : briefStatusMessage(brief.title, brief.status),
    };
  } catch (error) {
    return actionFailure(error);
  }
}
