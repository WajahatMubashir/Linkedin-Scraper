// A post carries several URN types. Share and ugcPost IDs are not interchangeable with the
// activity ID, so the type is preserved rather than assumed to be "activity".
const URN_TYPES = { activity: 'activity', share: 'share', ugcpost: 'ugcPost' };

function parsePostReference(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('A LinkedIn post URL or numeric post ID is required.');
  }

  let value = input.trim();
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep the original value when it contains a malformed percent escape.
  }

  const patterns = [
    /urn:li:(activity|share|ugcPost):(\d+)/i,
    /(activity|share|ugcPost)[-:/](\d+)/i,
  ];

  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) {
      return { postId: match[2], urnType: URN_TYPES[match[1].toLowerCase()] || 'activity' };
    }
  }

  const plainMatch = value.match(/^(\d{10,})$/);
  if (plainMatch) return { postId: plainMatch[1], urnType: 'activity' };

  throw new Error(`Could not extract a LinkedIn post ID from: "${input}".`);
}

function extractPostId(input) {
  return parsePostReference(input).postId;
}

function normalizePostInput(input) {
  const { postId, urnType } = parsePostReference(input);
  const trimmed = String(input).trim();
  // A URL the user pasted is the most reliable thing to navigate to. Reconstruct only
  // when the input was a bare ID or URN.
  const isFullUrl = /^https?:\/\/([\w-]+\.)*linkedin\.com\//i.test(trimmed);

  return {
    postId,
    urnType,
    url: isFullUrl ? trimmed : `https://www.linkedin.com/feed/update/urn:li:${urnType}:${postId}/`,
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatRelativeTime(date) {
  const now = new Date();
  const diff = Math.max(0, now - date);
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const weeks = Math.floor(days / 7);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);

  if (years > 0) return `${years}y`;
  if (months > 0) return `${months}mo`;
  if (weeks > 0) return `${weeks}w`;
  if (days > 0) return `${days}d`;
  if (hours > 0) return `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

function parseCompactNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value) return 0;

  const match = String(value)
    .replace(/,/g, '')
    .trim()
    .match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);

  if (!match) return 0;
  const multiplier = { K: 1e3, M: 1e6, B: 1e9 }[(match[2] || '').toUpperCase()] || 1;
  return Math.round(Number(match[1]) * multiplier);
}

module.exports = {
  parsePostReference,
  extractPostId,
  normalizePostInput,
  sleep,
  formatRelativeTime,
  parseCompactNumber,
};
