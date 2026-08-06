const { formatRelativeTime, parseCompactNumber } = require('./utils');

const REACTION_KEYS = ['like', 'appreciation', 'empathy', 'interest', 'praise', 'entertainment'];

function emptyReactions() {
  return Object.fromEntries(REACTION_KEYS.map(key => [key, 0]));
}

// The collapsed comment UI exposes a total only. Per-type counts stay zero and
// reaction_breakdown_complete says so, rather than implying a real zero for each type.
function parseReactions(explicitTotal) {
  const total = parseCompactNumber(explicitTotal);
  return {
    total_reactions: total,
    reactions: emptyReactions(),
    reaction_breakdown_complete: total === 0,
  };
}

function extractCommentId(...values) {
  for (const value of values.flat(Infinity)) {
    if (!value) continue;
    const text = decodeURIComponentSafe(String(value));
    const patterns = [
      /urn:li:comment:\(activity:\d+,(\d+)\)/,
      /urn:li:comment:\(urn:li:activity:\d+,(\d+)\)/,
      /urn:li:fsd_comment:\((\d+),urn:li:activity:\d+\)/,
      /commentUrn=[^&]*?(\d{10,})/,
      /(?:comment|fsd_comment)[^\d]*(\d{10,})/i,
      /^(\d{10,})$/,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) return match[1];
    }
  }
  return null;
}

function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function timestampFromCommentId(commentId) {
  if (!commentId || !/^\d+$/.test(String(commentId))) return 0;
  try {
    const timestamp = Number(BigInt(commentId) >> 22n);
    return timestamp > 1_000_000_000_000 && timestamp < 4_000_000_000_000 ? timestamp : 0;
  } catch {
    return 0;
  }
}

function formatDateUtc(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function normalizeProfileUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url, 'https://www.linkedin.com');
    if (!/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return url;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

// The internal ACoAA... identifier rides along in ?miniProfileUrn=urn:li:fsd_profile:ACoAA...
// on the comment author link. It has to be read before normalizeProfileUrl drops the query.
function profileIdFromHref(href) {
  if (!href) return null;
  const decoded = decodeURIComponentSafe(String(href));
  const match = decoded.match(/urn:li:(?:fsd_profile|fs_miniProfile|miniProfile|member|person):([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

function profileIdFromUrl(url) {
  if (!url) return null;
  const match = String(url).match(/linkedin\.com\/(?:in|company|school)\/([^/?#]+)/i);
  return match ? match[1] : null;
}

function cleanName(name) {
  if (!name) return 'Unknown';
  return String(name)
    .replace(/View\s+.+?'s\s+profile/gi, '')
    .replace(/\s+/g, ' ')
    .trim() || 'Unknown';
}

// The permalink path uses the activity URN, but the comment URN keeps its own parent
// entity — ugcPost or share on many posts. Mixing those up produces a dead link.
function buildCommentUrl(commentId, postId, parentUrn) {
  if (!commentId || !postId) return '';
  const parent = /^\w+:\d+$/.test(String(parentUrn || '')) ? String(parentUrn) : `activity:${postId}`;
  const activityUrn = `urn:li:activity:${postId}`;
  const commentUrn = `urn:li:comment:(${parent},${commentId})`;
  const dashUrn = `urn:li:fsd_comment:(${commentId},urn:li:${parent})`;
  return `https://www.linkedin.com/feed/update/${activityUrn}?commentUrn=${encodeURIComponent(commentUrn)}&dashCommentUrn=${encodeURIComponent(dashUrn)}`;
}

function createComment(raw, postId, totalComments) {
  const commentId = extractCommentId(raw.comment_id, raw.commentUrn, raw.entityUrn, raw.dataId, raw.url);
  if (!commentId) throw new Error('Comment did not contain a usable LinkedIn comment ID.');

  const timestamp = Number(raw.timestamp) || timestampFromCommentId(commentId);
  const rawProfileHref = raw.profileUrlRaw || raw.profileUrl;
  const profileUrl = normalizeProfileUrl(rawProfileHref);
  const reactions = parseReactions(raw.totalReactions);

  return {
    comment_id: commentId,
    text: String(raw.text || '').trim(),
    posted_at: {
      timestamp,
      date: formatDateUtc(timestamp),
      relative: timestamp ? formatRelativeTime(new Date(timestamp)) : null,
      displayed: raw.displayedTime || null,
    },
    is_edited: Boolean(raw.isEdited),
    is_pinned: Boolean(raw.isPinned),
    comment_url: raw.commentUrl || buildCommentUrl(commentId, postId, raw.parentUrn),
    author: {
      name: cleanName(raw.authorName),
      headline: raw.authorHeadline || null,
      profile_id: raw.profileId || profileIdFromHref(rawProfileHref) || profileIdFromUrl(profileUrl),
      profile_url: profileUrl,
      profile_picture: raw.profilePicture || null,
    },
    stats: {
      ...reactions,
      comments: parseCompactNumber(raw.replyCount),
    },
    replies: [],
    post_input: String(postId),
    totalComments: Number(totalComments) || 0,
  };
}

module.exports = {
  REACTION_KEYS,
  parseReactions,
  extractCommentId,
  timestampFromCommentId,
  formatDateUtc,
  normalizeProfileUrl,
  profileIdFromHref,
  profileIdFromUrl,
  buildCommentUrl,
  createComment,
};
