import { z } from 'zod';
import { parseReportMonth, REPORT_MESSAGES } from '../rules/reports';

/**
 * "Gerar PDF" (`Agency\ReportController::generate`, METRICAS-072, METRICAS-076): o cliente pelo
 * ULID e o mês 'AAAA-MM' (mês 01–12, ano de 2000 a 2100). As mensagens são em pt-BR e dizem o
 * que fazer (no Laravel saíam as do framework, em inglês). Mês futuro é recusado pelo caso de
 * uso, no fuso do cliente.
 */
export const generateReportSchema = z.object({
  clientUlid: z
    .string()
    .length(26)
    .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  month: z
    .string({ error: REPORT_MESSAGES.monthRequired })
    .trim()
    .min(1, REPORT_MESSAGES.monthRequired)
    .max(7, REPORT_MESSAGES.monthInvalid)
    .refine((value) => parseReportMonth(value) !== null, REPORT_MESSAGES.monthInvalid),
});

export type GenerateReportInput = z.input<typeof generateReportSchema>;
