/**
 * Limites e padrões de `../config/agency.php` usados por regras puras e pelos
 * enums (PostType::maxMediaItems lê `agency.limits.carousel_max_items`).
 * Código puro, compartilhado por servidor e cliente.
 */

/** Limites da plataforma impostos pelo próprio sistema (Seção 7.1.5). */
export const PLATFORM_LIMITS = Object.freeze({
  captionMaxChars: 2200,
  captionTruncateAt: 125,
  hashtagsMax: 30,
  mentionsMax: 50,
  carouselMinItems: 2,
  carouselMaxItems: 10,
  publishPer24h: 50,
});

/** Padrões de aprovação (`agency.approval`). */
export const APPROVAL_DEFAULTS = Object.freeze({
  deadlineHours: 48,
  minApprovals: 1,
  magicLinkTtlHours: 168,
  magicLinkTokenBytes: 32,
});
