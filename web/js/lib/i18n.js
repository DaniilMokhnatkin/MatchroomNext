// Translation and locale-aware formatting.
// Dictionary values are strings with {placeholders} or plural objects keyed
// by Intl.PluralRules categories (ru: one/few/many, en: one/other).
import ru from '../i18n/ru.js';
import en from '../i18n/en.js';

const dictionaries = { ru, en };
let language = 'ru';
let plurals = new Intl.PluralRules('ru-RU');

export function setLanguage(value) {
  language = value === 'en' ? 'en' : 'ru';
  plurals = new Intl.PluralRules(locale());
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function getLanguage() { return language; }
export function locale() { return language === 'en' ? 'en-US' : 'ru-RU'; }

function fill(template, params) {
  return template.replace(/\{(\w+)\}/g, (whole, name) => {
    if (!params || !(name in params)) return whole;
    const value = params[name];
    return typeof value === 'number' ? number(value) : String(value);
  });
}

/** Translate `key`; `params.count` selects the plural form. */
export function t(key, params) {
  const entry = dictionaries[language][key] ?? dictionaries.ru[key];
  if (entry === undefined) return key;
  if (typeof entry === 'string') return fill(entry, params);
  const count = Number(params?.count ?? 0);
  const form = entry[plurals.select(count)] ?? entry.other ?? entry.many ?? entry.one;
  return fill(form, params);
}

export function has(key) { return key in dictionaries[language]; }

// Intl formatters, made once per language and kind of format. Number#toLocaleString and
// Date#toLocale*String build a new ICU formatter on every call: 6-30 µs each, which a
// list of a hundred rows pays several times per render. The output is the same.
const formatters = new Map();

function formatter(name, make) {
  const key = language + '|' + name;
  let value = formatters.get(key);
  if (!value) {
    value = make(locale());
    formatters.set(key, value);
  }
  return value;
}

const dates = (name, options) => formatter(name, tag => new Intl.DateTimeFormat(tag, options));
const validDate = date => date instanceof Date ? !Number.isNaN(date.getTime()) : !!date;

export function number(value, options) {
  const format = options
    ? formatter('n' + JSON.stringify(options), tag => new Intl.NumberFormat(tag, options))
    : formatter('n', tag => new Intl.NumberFormat(tag));
  return format.format(Number(value));
}

/** Signed number with a true minus sign: +26, −18, 0. */
export function signed(value) {
  const n = Number(value);
  return (n > 0 ? '+' : n < 0 ? '−' : '') + number(Math.abs(n));
}

export function percent(value, digits = 0) {
  return formatter('p' + digits, tag => new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: digits, minimumFractionDigits: digits }))
    .format(Number(value));
}

export function dateLong(date) {
  return validDate(date) ? dates('dateLong', { day: 'numeric', month: 'long', year: 'numeric' }).format(date) : '—';
}

export function dateShort(date) {
  return validDate(date) ? dates('dateShort', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date) : '—';
}

export function dateCompact(date) {
  return validDate(date) ? dates('dateCompact', { day: 'numeric', month: 'short' }).format(date) : '—';
}

export function time(date, seconds = false) {
  if (!validDate(date)) return '—';
  return (seconds
    ? dates('timeSeconds', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : dates('time', { hour: '2-digit', minute: '2-digit' })).format(date);
}

export function dateTime(date) {
  return validDate(date) ? dates('dateTime', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date) : '—';
}

export function dayLabel(date, now = new Date()) {
  if (!validDate(date)) return '—';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return t('today');
  if (date.toDateString() === yesterday.toDateString()) return t('yesterday');
  return date.getFullYear() === now.getFullYear()
    ? dates('dayThisYear', { weekday: 'short', day: 'numeric', month: 'long' }).format(date)
    : dates('dayOtherYear', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

/** Compact duration: 45 с / 12 мин / 3 ч. */
export function duration(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (value < 60) return t('durationSec', { count: Math.floor(value) });
  if (value < 3600) return t('durationMin', { count: Math.floor(value / 60) });
  return t('durationHour', { count: Math.floor(value / 3600) });
}

/** Relative time for "updated 2 min ago" style labels. */
export function ago(date, now = Date.now()) {
  if (!date) return '—';
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 10) return t('justNow');
  return t('agoTemplate', { value: duration(seconds) });
}
