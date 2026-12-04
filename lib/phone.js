// Country dialling codes and E.164 formatting for phone sign-in.
//
// Kept apart from lib/supabase.js because none of it talks to a server: it is
// the dropdown's contents and the rules for turning what someone typed into
// the one shape Supabase and Twilio both require.
//
// E.164 is that shape: a plus, the country code, then the national number,
// digits only, no spaces or dashes, 15 digits at the outside. Twilio rejects
// anything else, and the rejection arrives as a generic failure, so the
// normalising happens here rather than being left to the person typing.

// Jordan first: it is the market, and the default selection. The rest are the
// countries its diaspora and its buyers actually dial from.
export const COUNTRIES = [
  { id: 'jo', dial: '962', en: 'Jordan',               ar: 'الأردن',         flag: '🇯🇴', nsn: [9, 9] },
  { id: 'sa', dial: '966', en: 'Saudi Arabia',         ar: 'السعودية',       flag: '🇸🇦', nsn: [9, 9] },
  { id: 'ae', dial: '971', en: 'United Arab Emirates', ar: 'الإمارات',       flag: '🇦🇪', nsn: [9, 9] },
  { id: 'kw', dial: '965', en: 'Kuwait',               ar: 'الكويت',         flag: '🇰🇼', nsn: [8, 8] },
  { id: 'qa', dial: '974', en: 'Qatar',                ar: 'قطر',            flag: '🇶🇦', nsn: [8, 8] },
  { id: 'bh', dial: '973', en: 'Bahrain',              ar: 'البحرين',        flag: '🇧🇭', nsn: [8, 8] },
  { id: 'om', dial: '968', en: 'Oman',                 ar: 'عُمان',          flag: '🇴🇲', nsn: [8, 8] },
  { id: 'us', dial: '1',   en: 'United States',        ar: 'الولايات المتحدة', flag: '🇺🇸', nsn: [10, 10] },
  { id: 'ca', dial: '1',   en: 'Canada',               ar: 'كندا',           flag: '🇨🇦', nsn: [10, 10] },
  { id: 'gb', dial: '44',  en: 'United Kingdom',       ar: 'المملكة المتحدة', flag: '🇬🇧', nsn: [10, 10] }
];

export const DEFAULT_COUNTRY = 'jo';

export function countryById(id) {
  return COUNTRIES.find(c => c.id === id) || COUNTRIES[0];
}

// Arabic-Indic and Eastern Arabic-Indic digits, which an Arabic keyboard
// produces and which every downstream check would otherwise read as nothing.
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

function westernise(s) {
  return String(s == null ? '' : s).replace(ARABIC_DIGITS, d => {
    const c = d.charCodeAt(0);
    return String(c >= 0x06F0 ? c - 0x06F0 : c - 0x0660);
  });
}

/** Just the digits someone typed, with Arabic numerals folded to 0-9. */
export function digitsOf(input) {
  return westernise(input).replace(/\D/g, '');
}

/**
 * The national number, with the habits people actually type stripped off:
 * a leading 0 (how a local number is written everywhere in this list), and
 * the country's own dialling code if they typed that too.
 */
export function nationalNumber(input, country) {
  let d = digitsOf(input);
  // 00 is how the whole of this list writes an international call, and people
  // paste numbers in that form constantly: 00962 79... Strip it before
  // anything else, or the 00 is read as part of the number and the result is
  // too long to be valid.
  if (d.startsWith('00')) d = d.slice(2);
  if (country && d.startsWith(country.dial) && d.length > country.dial.length) {
    d = d.slice(country.dial.length);
  }
  return d.replace(/^0+/, '');
}

/** E.164, or null when what was typed cannot be one. */
export function toE164(input, countryId) {
  const c = countryById(countryId);
  const nsn = nationalNumber(input, c);
  if (!nsn) return null;
  const [min, max] = c.nsn;
  if (nsn.length < min || nsn.length > max) return null;
  const full = c.dial + nsn;
  if (full.length > 15) return null;
  return '+' + full;
}

export function isValid(input, countryId) {
  return toE164(input, countryId) !== null;
}

/** For display: +962 79 123 4567 — grouped, never re-parsed. */
export function pretty(input, countryId) {
  const c = countryById(countryId);
  const nsn = nationalNumber(input, c);
  if (!nsn) return '+' + c.dial;
  // Grouped the way each length is actually read aloud: 3-3-4 for the ten
  // digit countries, 2-3-4 for the nine, 4-4 for the eight.
  const groups = nsn.length >= 10 ? [nsn.slice(0, 3), nsn.slice(3, 6), nsn.slice(6)]
    : nsn.length === 9 ? [nsn.slice(0, 2), nsn.slice(2, 5), nsn.slice(5)]
    : nsn.length === 8 ? [nsn.slice(0, 4), nsn.slice(4)]
    : [nsn];
  return ('+' + c.dial + ' ' + groups.filter(Boolean).join(' ')).trim();
}

/**
 * An owner's number as it is read in Jordan, whatever spacing they typed:
 * 079 526 1583 for a mobile, 06 512 3456 for a landline, a Jordanian number
 * written internationally brought home, and +971 50 123 4567 for one from
 * elsewhere. Anything that is not a phone number comes back trimmed, as it
 * was. Same rule as the apps (Phone.readable).
 */
export function readable(raw) {
  const trimmed = String(raw == null ? '' : raw).trim();
  let d = digitsOf(trimmed);
  if (d.length < 6) return trimmed;
  if (trimmed.startsWith('+') || d.startsWith('00')) {
    if (d.startsWith('00')) d = d.slice(2);
    if (!d.startsWith('962')) {
      const c = COUNTRIES.find(k => d.startsWith(k.dial) && d.length - k.dial.length >= k.nsn[0] && d.length - k.dial.length <= k.nsn[1]);
      return c ? pretty(d.slice(c.dial.length), c.id) : '+' + d;
    }
    d = '0' + d.slice(3).replace(/^0+/, '');
  } else if (!d.startsWith('0') && (d.length === 9 || d.length === 8)) {
    d = '0' + d;
  }
  if (d.length === 10 && d.startsWith('07')) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  if (d.length === 9 && d.startsWith('0')) return `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
  return trimmed;
}

/** What to tell someone whose number was rejected, in their language. */
export function hintFor(countryId, ar) {
  const c = countryById(countryId);
  const [min, max] = c.nsn;
  const n = min === max ? String(min) : `${min}–${max}`;
  return ar
    ? `أدخل رقماً من ${n} أرقام بعد ${'+' + c.dial}، بدون الصفر الأول.`
    : `Enter the ${n}-digit number after +${c.dial}, without the leading zero.`;
}
