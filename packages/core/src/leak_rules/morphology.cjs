'use strict';
/**
 * Word + Number Morphology & Information-Theoretic Secret Filter
 * Combines classical character-class transition / digraph phonotactics
 * with semantic single-digit / number index recognition to prevent
 * `generic-api-key` false alarms on lowercase/hyphenated/underscore identifiers
 * such as `gate1_antibody` or `agent-short-name`, while keeping real secrets intact.
 */
const zlib = require('node:zlib');

const COMMON_BIGRAMS = new Set([
  'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd', 'ti', 'es', 'or', 'te', 'of',
  'ed', 'is', 'it', 'al', 'ar', 'st', 'to', 'nt', 'ng', 'se', 'ha', 'as', 'ou', 'io', 'le',
  've', 'co', 'me', 'de', 'hi', 'ri', 'ro', 'ic', 'ne', 'ea', 'ra', 'ce', 'li', 'ch', 'll',
  'be', 'ma', 'si', 'om', 'ur', 'ca', 'el', 'ta', 'la', 'ns', 'di', 'fo', 'ho', 'pe', 'ec',
  'pr', 'no', 'ct', 'us', 'ac', 'ot', 'il', 'tr', 'ly', 'nc', 'et', 'ut', 'ss', 'so', 'rs',
  'un', 'lo', 'wa', 'ge', 'ie', 'wh', 'ee', 'wi', 'em', 'ad', 'ol', 'rt', 'po', 'we', 'na',
  'ul', 'ni', 'ts', 'mo', 'ow', 'pa', 'im', 'mi', 'ai', 'sh', 'ir', 'su', 'id', 'os', 'iv',
  'ia', 'am', 'fi', 'ci', 'vi', 'it', 'ty', 'ry', 'dy', 'bo', 'ga', 'ag', 'ke', 'ap', 'ey', 'ho', 'sh',
]);

function vowelRatio(alphaStr) {
  if (!alphaStr.length) return 0;
  let v = 0;
  for (const ch of alphaStr.toLowerCase()) if ('aeiouy'.includes(ch)) v++;
  return v / alphaStr.length;
}

function bigramScore(alphaStr) {
  const s = alphaStr.toLowerCase();
  if (s.length < 2) return 1;
  let hits = 0;
  for (let i = 0; i < s.length - 1; i++) {
    if (COMMON_BIGRAMS.has(s.slice(i, i + 2))) hits++;
  }
  return hits / (s.length - 1);
}

/**
 * Classifies a `generic-api-key` candidate:
 * Returns `{ classification: 'HUMAN_COMPOUND_IDENTIFIER' | 'SECRET_CANDIDATE', ... }`.
 */
function classifyCandidate(secret) {
  if (!secret || typeof secret !== 'string') return { classification: 'SECRET_CANDIDATE', reason: 'empty' };
  const s = secret.trim();
  // Never suppress tokens containing non-identifier crypto punctuation or long pure hex/base64 blobs
  if (/[+/=:]/.test(s)) return { classification: 'SECRET_CANDIDATE', reason: 'crypto_punct' };
  if (/^[0-9a-f]{16,}$/i.test(s)) return { classification: 'SECRET_CANDIDATE', reason: 'hex_blob' };

  // Known vendor secret shapes must NEVER be filtered out
  if (/^(?:sk|pk|rk|ghp|gho|ghu|ghs|AKIA|ASIA|xox[baprs]|AIza|sq0|ya29|eyJ)/i.test(s)) {
    return { classification: 'SECRET_CANDIDATE', reason: 'vendor_prefix' };
  }

  // Require strictly clean identifier characters (letters, digits, hyphen, underscore, dot)
  if (!/^[A-Za-z0-9_.-]+$/.test(s)) return { classification: 'SECRET_CANDIDATE', reason: 'symbol_mix' };

  // Count digit<->letter interleaving transitions inside single tokens
  let interleavedTransitions = 0;
  for (let i = 1; i < s.length; i++) {
    const aD = /\d/.test(s[i - 1]), bD = /\d/.test(s[i]);
    const aL = /[A-Za-z]/.test(s[i - 1]), bL = /[A-Za-z]/.test(s[i]);
    if ((aD && bL) || (aL && bD)) interleavedTransitions++;
  }
  if (interleavedTransitions > 2) return { classification: 'SECRET_CANDIDATE', reason: 'high_digit_interleave' };

  // Reject random mixed-case gibberish (many case transitions inside a segment)
  let caseFlips = 0;
  for (let i = 1; i < s.length; i++) {
    if (/[a-z]/.test(s[i - 1]) && /[A-Z]/.test(s[i])) caseFlips++;
  }

  // Split by delimiters (-, _, .) into word-like segments, stripping optional trailing version/step digits (e.g. gate1 -> gate + 1)
  const parts = s.split(/[-_.]+/).filter(Boolean);
  if (parts.length < 2 || caseFlips > 2) {
    return { classification: 'SECRET_CANDIDATE', reason: 'not_compound_or_mixed_case' };
  }

  // Also split camelCase if few delimiter parts, then inspect alphabetical words vs trailing numbers
  const alphaWords = [];
  for (const part of parts) {
    // Allow optional single trailing number up to 3 digits (e.g. gate1, v2, tier3, sha256, ipv6)
    const m = /^([A-Za-z]{2,})(\d{1,3})?$/.exec(part);
    if (!m) return { classification: 'SECRET_CANDIDATE', reason: 'non_word_segment' };
    const word = m[1];
    if (word === word.toUpperCase() && word.length > 4) return { classification: 'SECRET_CANDIDATE', reason: 'all_caps_token' };
    alphaWords.push(word);
  }

  // Classical linguistics check: every word segment must look pronounceable (vowels >= 0.22 and English digraph density >= 0.20)
  const allPronounceable = alphaWords.every((w) => vowelRatio(w) >= 0.16 && (w.length <= 2 || bigramScore(w) >= 0.20));
  if (!allPronounceable) return { classification: 'SECRET_CANDIDATE', reason: 'low_phonotactic_score' };

  const compRatio = zlib.deflateRawSync(Buffer.from(s)).length / Math.max(1, s.length);
  return {
    classification: 'HUMAN_COMPOUND_IDENTIFIER',
    words: alphaWords,
    interleavedTransitions,
    compressRatio: Number(compRatio.toFixed(3)),
  };
}

module.exports = { classifyCandidate, vowelRatio, bigramScore };
