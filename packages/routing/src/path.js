/**
 * Request-target validation and path canonicalization.
 * Ensures routing evaluation and upstream forwarding operate on the exact same canonical path.
 *
 * Rejected request targets:
 * - Not starting with `/` (blocks absolute-form SSRF URLs and `*`)
 * - Control characters (`0x00–0x1F`, `0x7F`), backslashes `\`, or fragments `#`
 * - Malformed percent-encoding (e.g. `%E0%A4%A`, stray `%`)
 * - Encoded path separators (`%2f`, `%2F`, `%5c`, `%5C`) or encoded null byte (`%00`)
 * - Encoded or raw dot-segments (`.` or `..`, including `%2e` / `%2E`)
 * - Duplicate consecutive slashes (`//`)
 */

const ENCODED_SEPARATOR_OR_NULL_PATTERN = /%(?:2f|5c|00)/i;
const ENCODED_DOT_SEGMENT_PATTERN = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

/**
 * Return true if the string contains ASCII control characters (0x00–0x1F or 0x7F).
 * @param {string} value
 * @returns {boolean}
 */
function hasControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * @typedef {{
 *   ok: true,
 *   canonicalPath: string,
 *   queryString: string,
 *   rawPath: string,
 *   hadTrailingSlash: boolean,
 * }} CanonicalTargetOk
 */

/**
 * @typedef {{
 *   ok: false,
 *   reason: string,
 * }} CanonicalTargetErr
 */

/**
 * @typedef {CanonicalTargetOk | CanonicalTargetErr} CanonicalTargetResult
 */

/**
 * Validate and canonicalize an HTTP request target (path + optional query string).
 * @param {string} rawTarget
 * @returns {CanonicalTargetResult}
 */
export function canonicalizeRequestTarget(rawTarget) {
  if (typeof rawTarget !== 'string' || rawTarget.length === 0) {
    return { ok: false, reason: 'EMPTY_REQUEST_TARGET' };
  }
  if (hasControlChar(rawTarget)) {
    return { ok: false, reason: 'CONTROL_CHAR_IN_TARGET' };
  }
  if (rawTarget.includes('#')) {
    return { ok: false, reason: 'FRAGMENT_NOT_ALLOWED' };
  }
  if (!rawTarget.startsWith('/')) {
    return { ok: false, reason: 'INVALID_REQUEST_TARGET_PREFIX' };
  }

  const queryIdx = rawTarget.indexOf('?');
  const rawPath = queryIdx === -1 ? rawTarget : rawTarget.slice(0, queryIdx);
  const queryString = queryIdx === -1 ? '' : rawTarget.slice(queryIdx + 1);

  if (rawPath.includes('\\')) {
    return { ok: false, reason: 'BACKSLASH_NOT_ALLOWED' };
  }
  if (rawPath.includes('//')) {
    return { ok: false, reason: 'DUPLICATE_SLASH' };
  }
  if (ENCODED_SEPARATOR_OR_NULL_PATTERN.test(rawPath)) {
    return { ok: false, reason: 'ENCODED_SEPARATOR_OR_NULL' };
  }
  if (ENCODED_DOT_SEGMENT_PATTERN.test(rawPath)) {
    return { ok: false, reason: 'DOT_SEGMENT_NOT_ALLOWED' };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { ok: false, reason: 'MALFORMED_PERCENT_ENCODING' };
  }

  if (hasControlChar(decoded) || decoded.includes('\\') || decoded.includes('//')) {
    return { ok: false, reason: 'AMBIGUOUS_DECODED_PATH' };
  }

  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, reason: 'DOT_SEGMENT_NOT_ALLOWED' };
  }

  const hadTrailingSlash = decoded.length > 1 && decoded.endsWith('/');
  const canonicalPath = hadTrailingSlash ? decoded.slice(0, -1) : decoded;

  return {
    ok: true,
    canonicalPath,
    queryString,
    rawPath,
    hadTrailingSlash,
  };
}

/**
 * Normalize a configured route pattern (stripping trailing slash except root `/`).
 * Rejects invalid patterns by returning null.
 * @param {string} pattern
 * @param {'exact' | 'param' | 'prefix' | 'wildcard'} matchType
 * @returns {string | null}
 */
export function normalizeRoutePattern(pattern, matchType) {
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
    return null;
  }
  if (hasControlChar(pattern) || pattern.includes('\\') || pattern.includes('//')) {
    return null;
  }
  if (pattern.includes('?') || pattern.includes('#')) {
    return null;
  }
  if (pattern.split('/').some((seg) => seg === '.' || seg === '..')) {
    return null;
  }
  if (matchType === 'wildcard') {
    const starCount = (pattern.match(/\*/g) ?? []).length;
    if (starCount !== 1 || !pattern.endsWith('/*')) {
      return null;
    }
    return pattern;
  }
  if (matchType === 'prefix') {
    const stripped = pattern.endsWith('/*') ? pattern.slice(0, -2) || '/' : pattern;
    return stripped.length > 1 && stripped.endsWith('/') ? stripped.slice(0, -1) : stripped;
  }
  if (pattern.includes('*')) {
    return null;
  }
  return pattern.length > 1 && pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
}

/**
 * Safely apply a configured path rewrite against a canonical path.
 * Returns null if the resulting path fails canonical validation.
 * @param {string} canonicalPath
 * @param {import('@gateforge/contracts').PathRewrite | undefined} rewrite
 * @returns {string | null}
 */
export function applyPathRewrite(canonicalPath, rewrite) {
  if (!rewrite) {
    return canonicalPath;
  }
  let nextPath = canonicalPath;
  if (rewrite.stripPrefix) {
    const prefix =
      rewrite.stripPrefix.length > 1 && rewrite.stripPrefix.endsWith('/')
        ? rewrite.stripPrefix.slice(0, -1)
        : rewrite.stripPrefix;
    if (nextPath === prefix) {
      nextPath = '/';
    } else if (nextPath.startsWith(`${prefix}/`)) {
      nextPath = nextPath.slice(prefix.length) || '/';
    }
  }
  if (rewrite.replacePrefix) {
    const prefix =
      rewrite.replacePrefix.length > 1 && rewrite.replacePrefix.endsWith('/')
        ? rewrite.replacePrefix.slice(0, -1)
        : rewrite.replacePrefix;
    nextPath = nextPath === '/' ? prefix : `${prefix}${nextPath}`;
  }
  const check = canonicalizeRequestTarget(nextPath);
  return check.ok ? check.canonicalPath : null;
}

/**
 * Normalize an HTTP Host header value by stripping optional port and lowercasing.
 * Rejects malformed host values containing whitespace, paths, or `@`.
 * @param {string | string[] | undefined} rawHost
 * @returns {string | null}
 */
export function normalizeHost(rawHost) {
  const value = Array.isArray(rawHost) ? (rawHost.length === 1 ? rawHost[0] : null) : rawHost;
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed.length === 0 ||
    hasControlChar(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes('@') ||
    trimmed.includes(' ')
  ) {
    return null;
  }
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket === -1) {
      return null;
    }
    return trimmed.slice(0, endBracket + 1);
  }
  const colonIdx = trimmed.indexOf(':');
  return colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
}
