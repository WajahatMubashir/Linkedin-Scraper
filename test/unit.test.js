const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractPostId,
  normalizePostInput,
  parseCompactNumber,
} = require('../src/utils');
const {
  extractCommentId,
  timestampFromCommentId,
  profileIdFromHref,
  createComment,
} = require('../src/schema');
const {
  nestComments,
  countReplies,
  buildReport,
  REPLY_BUTTON_PATTERN,
  MORE_COMMENTS_PATTERN,
  SEE_MORE_TEXT_PATTERN,
  TIME_LABEL_PATTERN,
} = require('../src/browser-scraper');
const {
  csvCell,
  flattenComments,
  describeCompleteness,
  collectEngagers,
  todayStamp,
  ENGAGER_HEADERS,
} = require('../src/output');

test('extracts activity IDs from common LinkedIn post URLs', () => {
  assert.equal(
    extractPostId('https://www.linkedin.com/feed/update/urn:li:activity:7289521182721093633'),
    '7289521182721093633'
  );
  assert.equal(
    extractPostId('https://www.linkedin.com/posts/name_topic-activity-7320867199693246465-BAA0/'),
    '7320867199693246465'
  );
  assert.equal(extractPostId('urn%3Ali%3Ashare%3A7289521182721093633'), '7289521182721093633');
  assert.equal(normalizePostInput('7289521182721093633').postId, '7289521182721093633');
  assert.throws(() => extractPostId('not-a-linkedin-post'));
});

test('handles ugcPost and share slugs, and navigates to the URL as given', () => {
  const ugc = 'https://www.linkedin.com/posts/sadia-adeel-3b9696338_discover-what-content-decay-is-why-it-silently-ugcPost-7489945498393698304-gtyv/';
  const parsed = normalizePostInput(ugc);
  assert.equal(parsed.postId, '7489945498393698304');
  assert.equal(parsed.urnType, 'ugcPost');
  assert.equal(parsed.url, ugc, 'a pasted URL is navigated to verbatim');

  assert.equal(normalizePostInput('urn:li:ugcPost:7489945498393698304').urnType, 'ugcPost');
  assert.equal(
    normalizePostInput('urn:li:ugcPost:7489945498393698304').url,
    'https://www.linkedin.com/feed/update/urn:li:ugcPost:7489945498393698304/',
    'a bare URN keeps its own type instead of being rewritten as an activity'
  );
  assert.equal(normalizePostInput('7289521182721093633').urnType, 'activity');
});

test('parses compact engagement counts', () => {
  assert.equal(parseCompactNumber('1,234 reactions'), 1234);
  assert.equal(parseCompactNumber('1.2K'), 1200);
  assert.equal(parseCompactNumber('3M'), 3_000_000);
  assert.equal(parseCompactNumber(''), 0);
});

test('extracts comment IDs and timestamps from LinkedIn snowflakes', () => {
  const id = '7300446765722345474';
  assert.equal(extractCommentId(`urn:li:comment:(activity:7289521182721093633,${id})`), id);
  assert.equal(
    extractCommentId(`urn:li:fsd_comment:(${id},urn:li:activity:7289521182721093633)`),
    id
  );
  assert.equal(timestampFromCommentId(id), 1740562144690);
});

test('maps and nests comments while preserving profile URLs', () => {
  const postId = '7289521182721093633';
  const records = [
    {
      comment_id: '7300446765722345474',
      text: 'Top-level comment',
      authorName: 'Puneet Kumar',
      authorHeadline: 'Business Manager',
      profileUrl: 'https://www.linkedin.com/in/puneetkumarb4a?miniProfileUrn=abc',
      totalReactions: '2',
      replyCount: '1 reply',
    },
    {
      comment_id: '7300446765722345475',
      parent_id: '7300446765722345474',
      text: 'A reply',
      authorName: 'Reply Author',
      profileUrl: '/in/reply-author/',
    },
  ];

  const { comments } = nestComments(records, postId, 186, 100);
  assert.equal(comments.length, 1);
  assert.equal(countReplies(comments), 1);
  assert.equal(comments[0].author.profile_url, 'https://www.linkedin.com/in/puneetkumarb4a');
  assert.equal(comments[0].stats.total_reactions, 2);
  assert.equal(comments[0].stats.reaction_breakdown_complete, false);
  assert.equal(comments[0].replies[0].text, 'A reply');
  assert.match(comments[0].comment_url, /commentUrn=/);
});

test('creates stable JSON fields and CSV-safe rows', () => {
  const comment = createComment({
    comment_id: '7299126829221646336',
    text: 'Hello, "world"\nNext line',
    authorName: 'Dominic Sedrani',
    profileUrl: 'https://www.linkedin.com/in/sedrani',
  }, '7289521182721093633', 186);

  assert.equal(comment.posted_at.timestamp, 1740247447305);
  assert.equal(comment.posted_at.date, '2025-02-22 18:04:07 UTC');
  assert.equal(comment.totalComments, 186);
  assert.equal(flattenComments([comment]).length, 1);
  assert.equal(csvCell(comment.text), '"Hello, ""world""\nNext line"');
});

test('keeps the internal ACoAA profile ID and a clean profile URL', () => {
  const href = '/in/puneetkumarb4a?miniProfileUrn=urn%3Ali%3Afsd_profile%3AACoAABDvUC4BP1QhTr9xxIuyKR5858GdPeoQnEw';
  assert.equal(profileIdFromHref(href), 'ACoAABDvUC4BP1QhTr9xxIuyKR5858GdPeoQnEw');

  const comment = createComment({
    comment_id: '7300446765722345474',
    text: 'Comment',
    authorName: 'Puneet Kumar',
    profileUrlRaw: href,
    profileUrl: `https://www.linkedin.com${href}`,
  }, '7289521182721093633', 186);

  assert.equal(comment.author.profile_id, 'ACoAABDvUC4BP1QhTr9xxIuyKR5858GdPeoQnEw');
  assert.equal(comment.author.profile_url, 'https://www.linkedin.com/in/puneetkumarb4a');
});

test('falls back to the public slug when no internal profile ID is present', () => {
  const comment = createComment({
    comment_id: '7300446765722345474',
    text: 'Comment',
    authorName: 'Slug Only',
    profileUrl: 'https://www.linkedin.com/in/slug-only/',
  }, '7289521182721093633', 186);

  assert.equal(comment.author.profile_id, 'slug-only');
});

test('a reply does not mark its parent as edited or pinned', () => {
  // extractDomRecords reads edited/pinned from the comment's own subtree, so a parent
  // carrying an edited reply must arrive here with isEdited false.
  const records = [
    { comment_id: '7300446765722345474', text: 'Parent', authorName: 'A', isEdited: false, isPinned: false },
    { comment_id: '7300446765722345475', parent_id: '7300446765722345474', text: 'Edited reply', authorName: 'B', isEdited: true, isPinned: true },
  ];

  const { comments } = nestComments(records, '7289521182721093633', 2, 100);
  assert.equal(comments[0].is_edited, false);
  assert.equal(comments[0].is_pinned, false);
  assert.equal(comments[0].replies[0].is_edited, true);
  assert.equal(comments[0].replies[0].is_pinned, true);
});

test('lists each person once, across repeat comments, replies, and separate posts', () => {
  const person = (name, profileId, headline = '') => ({
    author: {
      name,
      headline,
      profile_id: profileId,
      profile_url: `https://www.linkedin.com/in/${profileId}`,
    },
    replies: [],
  });

  const postOne = [
    { ...person('Repeat Commenter', 'repeat-commenter', 'SEO Lead'), replies: [person('Reply Author', 'reply-author')] },
    person('Repeat Commenter', 'repeat-commenter', 'SEO Lead'),
  ];
  // The same person engaging on a second post must not add a second row when the two posts merge.
  const postTwo = [person('Repeat Commenter', 'repeat-commenter', 'SEO Lead'), person('Solo', 'solo')];

  const engagers = collectEngagers([postOne, postTwo]);
  assert.deepEqual(engagers.map(p => p.author_profile_id), ['repeat-commenter', 'reply-author', 'solo']);
  assert.equal(engagers[0].author_headline, 'SEO Lead');
  assert.equal(engagers[0].author_profile_url, 'https://www.linkedin.com/in/repeat-commenter');
});

test('the engager CSV keeps the agreed columns and stamps the scrape date last', () => {
  assert.deepEqual(ENGAGER_HEADERS, [
    'author_name',
    'author_headline',
    'author_profile_id',
    'author_profile_url',
    'scraped_date',
  ]);
  assert.equal(todayStamp(new Date(2026, 7, 6)), '2026-08-06');
  assert.match(todayStamp(), /^\d{4}-\d{2}-\d{2}$/);
});

test('button patterns separate text expanders from comment loaders', () => {
  assert.ok(SEE_MORE_TEXT_PATTERN.test('…see more'));
  assert.ok(SEE_MORE_TEXT_PATTERN.test('see more'));
  assert.ok(!SEE_MORE_TEXT_PATTERN.test('Load more comments'), 'must not hijack the comment loader');
  assert.ok(!SEE_MORE_TEXT_PATTERN.test('See more comments'));

  assert.ok(MORE_COMMENTS_PATTERN.test('Load more comments'));
  assert.ok(MORE_COMMENTS_PATTERN.test('Show previous comments'));
  assert.ok(!MORE_COMMENTS_PATTERN.test('…see more'));

  assert.ok(REPLY_BUTTON_PATTERN.test('3 replies'.replace(/^/, 'Load ')));
  assert.ok(REPLY_BUTTON_PATTERN.test('View previous replies'));
  assert.ok(REPLY_BUTTON_PATTERN.test('Show 1 reply'));
  assert.ok(!REPLY_BUTTON_PATTERN.test('Load more comments'));
});

test('accepts time labels and rejects the connection-degree badge', () => {
  // LinkedIn gives the degree and the timestamp the same class, so the value is validated.
  for (const label of ['3d', '2 h', '5w', '10mo', '1y', '45s', '3 days ago', 'just now']) {
    assert.ok(TIME_LABEL_PATTERN.test(label), `${label} should read as a time`);
  }
  for (const label of ['3rd+', '2nd', '1st', 'Author', 'Following', '']) {
    assert.ok(!TIME_LABEL_PATTERN.test(label), `${label} should not read as a time`);
  }
});

test('builds comment permalinks on the right parent entity', () => {
  const comment = createComment({
    comment_id: '7489999794317213696',
    parentUrn: 'ugcPost:7489945498393698304',
    text: 'On a ugcPost',
    authorName: 'Jumana Ratlamwala',
  }, '7489945498817323008', 2);

  const url = decodeURIComponent(comment.comment_url);
  assert.match(url, /\/feed\/update\/urn:li:activity:7489945498817323008\?/, 'path uses the activity URN');
  assert.match(url, /commentUrn=urn:li:comment:\(ugcPost:7489945498393698304,7489999794317213696\)/);
  assert.match(url, /dashCommentUrn=urn:li:fsd_comment:\(7489999794317213696,urn:li:ugcPost:7489945498393698304\)/);

  const fallback = createComment({
    comment_id: '7300446765722345474',
    text: 'No parent URN in markup',
    authorName: 'Someone',
  }, '7289521182721093633', 1);
  assert.match(decodeURIComponent(fallback.comment_url), /comment:\(activity:7289521182721093633,/);
});

test('reports partial exports instead of presenting them as complete', () => {
  const comments = [{ replies: [{ replies: [] }] }];

  const partial = buildReport({
    postId: '7289521182721093633',
    activityId: '7289521182721093633',
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7289521182721093633/',
    displayedTotal: 186,
    sort: 'recent',
    sortApplied: 'recent',
    loading: { stopReason: 'max-rounds', rounds: 120 },
    comments,
    skipped: 0,
  });

  assert.equal(partial.top_level_loaded, 1);
  assert.equal(partial.replies_loaded, 1);
  assert.equal(partial.total_records, 2);
  assert.equal(partial.complete, false);
  assert.match(describeCompleteness(partial), /^PARTIAL: 2 of 186/);

  const complete = buildReport({
    postId: '7289521182721093633',
    activityId: '7289521182721093633',
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7289521182721093633/',
    displayedTotal: 2,
    sort: 'recent',
    sortApplied: 'recent',
    loading: { stopReason: 'no-new-comments', rounds: 4 },
    comments,
    skipped: 0,
  });

  assert.equal(complete.complete, true);
  assert.match(describeCompleteness(complete), /^Complete: 2 of 2/);

  const unknown = buildReport({
    postId: '7289521182721093633',
    activityId: '7289521182721093633',
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7289521182721093633/',
    displayedTotal: 0,
    sort: 'recent',
    sortApplied: 'unknown (no sort control found)',
    loading: { stopReason: 'no-new-comments', rounds: 3 },
    comments,
    skipped: 2,
  });

  assert.equal(unknown.displayed_total_comments, null);
  assert.equal(unknown.complete, null);
  assert.equal(unknown.skipped_records, 2);
  assert.match(describeCompleteness(unknown), /completeness is unverified/);
});
