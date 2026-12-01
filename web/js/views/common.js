// Formatting helpers shared by several views.
import { h } from '../lib/dom.js';
import { t, signed, number, getLanguage } from '../lib/i18n.js';
import { chip } from '../ui/components.js';
import { icon } from '../lib/icons.js';
import { isDeveloper } from '../domain/matches.js';
import { routeHash } from '../lib/router.js';

/**
 * A player's avatar that opens their dossier. Inside another link (`nested`) it is
 * a span that navigates on click, since links cannot hold links.
 */
export function dossierLink(id, content, { nested = false, className = '', title = t('openDossier') } = {}) {
  if (!id) return content;
  if (!nested) return h('a', { class: ['dossier-link', className], href: routeHash('player', id), title, 'aria-label': title }, content);
  return h('span', {
    class: ['dossier-link', className], title,
    onClick(event) { event.preventDefault(); event.stopPropagation(); location.hash = routeHash('player', id); },
  }, content);
}

/** A commander's name in the app language, from its log code (commander-da-overclocker). */
export function commanderLabel(state, slug) {
  const names = state.boot.commanderNames || {};
  return names[slug]?.[getLanguage()] || names[slug]?.en || (slug || '—').replace(/^commander-[^-]+-/, '').replaceAll('-', ' ');
}

/** The gold badge of the Matchroom developer; compact ("DEV") inside lists. */
export function devBadge(id, { compact = false } = {}) {
  if (!isDeveloper(id)) return null;
  return h('span', { class: ['dev-badge', { 'is-compact': compact }], title: t('developerHint') },
    icon('code', 'icon-sm'), h('span', null, compact ? 'DEV' : t('developer')));
}

export const RESULT_TONE = { win: 'win', loss: 'loss', draw: 'neutral', unknown: 'neutral' };

export function resultText(result) {
  return t({ win: 'resultWin', loss: 'resultLoss', draw: 'resultDraw', unknown: 'resultUnknown' }[result] || 'resultUnknown');
}

export function resultLetter(result) {
  return t({ win: 'letterWin', loss: 'letterLoss', draw: 'letterDraw', unknown: 'letterUnknown' }[result] || 'letterUnknown');
}

export function resultChip(result) {
  return chip(resultText(result), { tone: RESULT_TONE[result] || 'neutral', dot: true });
}

/** Short delta text for lists: +26, −18, … (pending) or — (no data). */
export function deltaShort(change) {
  if (change.kind === 'confirmed') return signed(change.value);
  if (change.kind === 'pending') return '…';
  return '—';
}

export function deltaTitle(change) {
  if (change.kind === 'confirmed') return t('pointsDelta', { value: signed(change.value), count: Math.abs(change.value) });
  if (change.kind === 'pending') return t('deltaPending');
  if (change.kind === 'other') return t('deltaOtherAccount');
  return t('deltaNone');
}

export function deltaTone(change) {
  if (change.kind !== 'confirmed') return change.kind === 'pending' ? 'accent' : 'neutral';
  return change.value > 0 ? 'win' : change.value < 0 ? 'loss' : 'neutral';
}

export function roleText(role) {
  return t({ you: 'roleYou', recorder: 'roleRecorder', opponent: 'roleOpponent', ally: 'roleAlly', observer: 'roleObserver' }[role] || 'rolePlayer');
}

export function rankText(rank, score) {
  if (!rank) return '—';
  return '№ ' + number(rank) + (score !== null && score !== undefined ? ' · ' + number(score) : '');
}

/** Row of view-level controls placed above the content. */
export function toolbar(left, right) {
  return h('div', { class: 'toolbar' },
    h('div', { class: 'toolbar-group' }, left),
    right ? h('div', { class: 'toolbar-group toolbar-end' }, right) : null);
}
