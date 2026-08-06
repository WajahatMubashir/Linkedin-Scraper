const fs = require('fs');
const path = require('path');
const { countReplies } = require('./browser-scraper');

// The export is a people list, not a comment archive: one row per person who engaged,
// pooled across every post in the run.
const ENGAGER_HEADERS = [
  'author_name',
  'author_headline',
  'author_profile_id',
  'author_profile_url',
  'scraped_date',
];

function ensureParent(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function flattenComments(comments, parentCommentId = null, depth = 0) {
  const rows = [];
  for (const comment of comments) {
    rows.push({ comment, parentCommentId, depth });
    rows.push(...flattenComments(comment.replies || [], comment.comment_id, depth + 1));
  }
  return rows;
}

// Pools every post in the run into one deduplicated people list. Someone who commented
// five times, or engaged on three of the posts, still lands in exactly one row.
function collectEngagers(commentGroups) {
  const people = new Map();

  for (const comments of commentGroups) {
    for (const { comment } of flattenComments(comments)) {
      const author = comment.author || {};
      const key = dedupeKey(author);
      if (!key || people.has(key)) continue;
      people.set(key, {
        author_name: author.name || '',
        author_headline: author.headline || '',
        author_profile_id: author.profile_id || '',
        author_profile_url: author.profile_url || '',
      });
    }
  }

  return [...people.values()];
}

// profile_id is LinkedIn's own identifier and survives a display-name change, so it is the
// primary key; the URL and name only stand in when a comment carries no identifier at all.
function dedupeKey(author) {
  const candidate = author.profile_id || author.profile_url || author.name || '';
  return candidate.trim().toLowerCase();
}

function writeEngagersCsv(filePath, engagers, scrapedDate = todayStamp()) {
  ensureParent(filePath);
  const rows = engagers.map(person =>
    ENGAGER_HEADERS.map(header => (header === 'scraped_date' ? scrapedDate : person[header]))
  );
  const csv = [ENGAGER_HEADERS, ...rows].map(row => row.map(csvCell).join(',')).join('\n');
  fs.writeFileSync(filePath, `${csv}\n`, 'utf8');
  return filePath;
}

// Local date, so the stamp matches the day the person running the scrape actually saw.
function todayStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function outputSummary(comments, files = [], report = null) {
  return {
    topLevelComments: comments.length,
    replies: countReplies(comments),
    totalRecords: comments.length + countReplies(comments),
    files,
    report,
  };
}

// One line a person can act on: did the export finish, and if not, why.
function describeCompleteness(report) {
  if (!report) return '';

  const reasons = {
    'max-comments': 'stopped at the --max-comments limit',
    'max-rounds': 'stopped at the --max-rounds safety limit',
    'no-new-comments': 'LinkedIn stopped returning new comments',
    'no-comments': 'the post has no comments',
  };
  const reason = reasons[report.stop_reason] || report.stop_reason;

  if (report.displayed_total_comments === null) {
    return `LinkedIn did not display a comment total, so completeness is unverified (${reason}).`;
  }
  if (report.complete) {
    return `Complete: ${report.total_records} of ${report.displayed_total_comments} displayed comments captured.`;
  }
  return `PARTIAL: ${report.total_records} of ${report.displayed_total_comments} displayed comments captured — ${reason}.`;
}

module.exports = {
  ENGAGER_HEADERS,
  collectEngagers,
  writeEngagersCsv,
  todayStamp,
  flattenComments,
  csvCell,
  outputSummary,
  describeCompleteness,
};
