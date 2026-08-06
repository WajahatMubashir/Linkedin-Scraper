const { launchLinkedInContext, hasLinkedInSession } = require('./browser-session');
const { createComment } = require('./schema');
const { normalizePostInput, parseCompactNumber } = require('./utils');

const COMMENT_SELECTOR = [
  'article.comments-comment-entity',
  'article.comments-comment-item',
  '.comments-comment-item',
  '[data-id*="urn:li:comment"]',
  '[data-urn*="urn:li:comment"]',
].join(',');

// "Load more comments" must not be swallowed by the inline "…see more" text expander,
// so the text expander pattern is anchored to the end of the label.
const REPLY_BUTTON_PATTERN = /(?:view|show|load|see)\s+(?:\d[\d,.]*\s+)?(?:more\s+|previous\s+)?repl(?:y|ies)/i;
const MORE_COMMENTS_PATTERN = /(?:load|show|see)\s+(?:\d[\d,.]*\s+)?(?:more|previous)\s+comments?\b/i;
const SEE_MORE_TEXT_PATTERN = /(?:…|\.\.\.)?\s*(?:see|show)\s+more$/i;
const TIME_LABEL_PATTERN = /^(?:just now|\d+\s*(?:s|m|h|d|w|mo|y|sec|min|second|minute|hour|day|week|month|year)s?(?:\s+ago)?)$/i;
const SEE_MORE_TEXT_SELECTOR = '.feed-shared-inline-show-more-text button, .comments-comment-item__inline-show-more-text button';
const SORT_TOGGLE_SELECTOR = 'button.comments-sort-order-toggle__trigger, button.comments-sort-order-toggle__dropdown-trigger, .comments-sort-order-toggle button, button[aria-label*="sort" i]';

// Marks buttons the scraper intends to click. Index-based clicking goes stale as soon as
// LinkedIn injects new nodes; an attribute stays attached to the button it was set on.
const TARGET_ATTRIBUTE = 'data-lic-target';

function makeLogger(verbose, logger) {
  if (typeof logger === 'function') return logger;
  return verbose ? message => console.error(message) : () => {};
}

async function scrapeWithBrowser(input, options = {}) {
  const { postId, url } = normalizePostInput(input);
  const maxComments = positiveInteger(options.maxComments, 1000);
  const maxRounds = positiveInteger(options.maxRounds, 120);
  const timeout = positiveInteger(options.timeout, 120000);
  const sort = options.sort === 'relevant' ? 'relevant' : 'recent';
  const log = makeLogger(options.verbose, options.logger);

  const { context, profileDir } = await launchLinkedInContext({
    profileDir: options.profileDir,
    executablePath: options.executablePath,
    headless: options.headless,
  });

  try {
    if (!(await hasLinkedInSession(context)) && !options.guest) {
      throw new Error(
        `No LinkedIn login was found in ${profileDir}. Run "npm run setup" once, then retry.`
      );
    }

    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(Math.min(timeout, 30000));

    log(`Opening ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForTimeout(2500);
    await assertPostIsAccessible(page, profileDir);

    const displayedTotal = await readDisplayedTotal(page);
    const sortApplied = await applySortOrder(page, sort, log);
    log(`Comment sort: ${sortApplied}${displayedTotal ? ` | LinkedIn reports ${displayedTotal} comments` : ''}`);

    const loading = await revealComments(page, { maxComments, maxRounds, log });
    const records = await extractDomRecords(page);

    if (!records.length) {
      const pageText = await page.locator('body').innerText().catch(() => '');
      if (/no comments|be the first to comment/i.test(pageText)) {
        return { comments: [], report: buildReport({ postId, activityId: postId, url, displayedTotal, sort, sortApplied, loading, comments: [], skipped: 0 }) };
      }
      throw new Error(
        'The post opened, but no recognizable comment elements were found. LinkedIn may have changed its page markup, the post may have no comments, or comments may be restricted.'
      );
    }

    // Comment permalinks are built on the activity URN. A ugcPost or share ID from the
    // input URL is a different entity, so the real activity ID is read off the page.
    const activityId = activityIdFromRecords(records, await readActivityId(page, postId));
    if (activityId !== postId) log(`Resolved activity ID ${activityId} from the page (input ID was ${postId}).`);

    const { comments, skipped } = nestComments(records, activityId, displayedTotal || records.length, maxComments, log);
    const report = buildReport({ postId, activityId, url, displayedTotal, sort, sortApplied, loading, comments, skipped });
    log(`Extracted ${report.top_level_loaded} top-level comments and ${report.replies_loaded} replies (stop reason: ${report.stop_reason}).`);
    return { comments, report };
  } finally {
    await context.close();
  }
}

async function assertPostIsAccessible(page, profileDir) {
  const currentUrl = page.url();
  const title = await page.title().catch(() => '');
  const bodyText = await page.locator('body').innerText().catch(() => '');

  if (/\/login|\/authwall|\/checkpoint/i.test(currentUrl) || /sign in|join linkedin/i.test(title)) {
    throw new Error(`LinkedIn requires login or verification. Run "npm run setup" to refresh ${profileDir}.`);
  }

  if (/this post cannot be displayed|page doesn't exist|content is not available/i.test(bodyText)) {
    throw new Error('This LinkedIn post is unavailable to the logged-in account or the URL is invalid.');
  }
}

// LinkedIn defaults threads to "Most relevant", which hides comments no amount of
// "load more" clicking will reveal. Best effort: the applied sort is reported, never assumed.
async function applySortOrder(page, requested, log) {
  if (requested !== 'recent') return 'relevant (requested)';

  const toggle = page.locator(SORT_TOGGLE_SELECTOR).first();
  if (!(await toggle.isVisible().catch(() => false))) return 'unknown (no sort control found)';

  const before = (await toggle.innerText().catch(() => '')).trim();
  if (/most recent|newest/i.test(before)) return 'recent';

  if (!(await toggle.click({ timeout: 3000 }).then(() => true).catch(() => false))) {
    return 'unknown (sort control did not open)';
  }
  await page.waitForTimeout(800);

  if (!(await clickDropdownOption(page, /^(?:most recent|newest)$/i))) {
    await page.keyboard.press('Escape').catch(() => {});
    return 'unknown (could not select Most recent)';
  }

  await page.waitForTimeout(2500);
  const after = (await page.locator(SORT_TOGGLE_SELECTOR).first().innerText().catch(() => '')).trim();
  if (/most recent|newest/i.test(after)) {
    log('Switched comment sort to Most recent.');
    return 'recent';
  }
  return 'unknown (sort may not have applied)';
}

// The dropdown item is a plain div in the current markup, so matching by exact visible
// text and tagging the deepest hit beats guessing at role or class names.
async function clickDropdownOption(page, pattern) {
  const found = await page.evaluate(config => {
    const test = new RegExp(config.source, config.flags);
    const scopes = document.querySelectorAll(
      '.artdeco-dropdown__content, [role="menu"], [role="listbox"], .artdeco-dropdown--is-open'
    );

    const hits = [];
    for (const scope of scopes) {
      for (const node of scope.querySelectorAll('*')) {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!test.test(text)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width && rect.height) hits.push(node);
      }
    }

    document.querySelectorAll(`[${config.attribute}]`).forEach(node => node.removeAttribute(config.attribute));
    if (!hits.length) return false;

    // Nested matches share the same text; the last in document order is the innermost.
    hits[hits.length - 1].setAttribute(config.attribute, 'sort');
    return true;
  }, { source: pattern.source, flags: pattern.flags, attribute: TARGET_ATTRIBUTE }).catch(() => false);

  if (!found) return false;
  return page.locator(`[${TARGET_ATTRIBUTE}="sort"]`).first()
    .click({ timeout: 3000 }).then(() => true).catch(() => false);
}

async function revealComments(page, { maxComments, maxRounds, log }) {
  let stableRounds = 0;
  let previousCount = 0;

  for (let round = 1; round <= maxRounds; round++) {
    await expandCommentText(page);
    await expandReplies(page);

    if (await countTopLevel(page) >= maxComments) {
      log(`Reached the max-comments limit (${maxComments}).`);
      return { stopReason: 'max-comments', rounds: round };
    }

    const clickedMore = await clickFirstMatch(page, MORE_COMMENTS_PATTERN);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(clickedMore ? 1200 : 700);

    const nextCount = await page.locator(COMMENT_SELECTOR).count();
    if (nextCount <= previousCount && !clickedMore) stableRounds++;
    else stableRounds = 0;

    if (round === 1 || round % 10 === 0 || nextCount !== previousCount) {
      log(`Loading comments: ${nextCount} visible.`);
    }

    previousCount = nextCount;
    if (stableRounds >= 3) return { stopReason: 'no-new-comments', rounds: round };
  }

  log(`Stopped after ${maxRounds} loading rounds.`);
  return { stopReason: 'max-rounds', rounds: maxRounds };
}

async function countTopLevel(page) {
  return page.$$eval(
    COMMENT_SELECTOR,
    (nodes, selector) => nodes.filter(node => !node.parentElement?.closest(selector)).length,
    COMMENT_SELECTOR
  ).catch(() => 0);
}

// Tags every clickable match in one page evaluation, so a round costs a handful of
// round trips instead of two per button on the page.
async function tagButtons(page, { pattern, selector = null, limit = 100 }) {
  return page.$$eval('button', (buttons, config) => {
    const test = new RegExp(config.source, config.flags);
    let tagged = 0;

    for (const button of buttons) {
      button.removeAttribute(config.attribute);
      if (tagged >= config.limit) continue;

      const label = `${button.innerText || ''} ${button.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const matches = test.test(label) || (config.selector ? button.matches(config.selector) : false);
      if (!matches || button.disabled) continue;

      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;

      button.setAttribute(config.attribute, String(tagged));
      tagged++;
    }

    return tagged;
  }, {
    source: pattern.source,
    flags: pattern.flags,
    selector,
    limit,
    attribute: TARGET_ATTRIBUTE,
  }).catch(() => 0);
}

async function clickTagged(page, index) {
  const button = page.locator(`[${TARGET_ATTRIBUTE}="${index}"]`).first();
  return button.click({ timeout: 1500 }).then(() => true).catch(() => false);
}

async function expandCommentText(page) {
  const tagged = await tagButtons(page, {
    pattern: SEE_MORE_TEXT_PATTERN,
    selector: SEE_MORE_TEXT_SELECTOR,
    limit: 200,
  });

  for (let index = 0; index < tagged; index++) {
    await clickTagged(page, index);
  }
}

async function expandReplies(page) {
  const tagged = await tagButtons(page, { pattern: REPLY_BUTTON_PATTERN, limit: 40 });
  let clicked = 0;

  for (let index = 0; index < tagged; index++) {
    if (await clickTagged(page, index)) clicked++;
  }

  if (clicked) await page.waitForTimeout(700);
  return clicked;
}

async function clickFirstMatch(page, pattern) {
  const tagged = await tagButtons(page, { pattern, limit: 1 });
  return tagged ? clickTagged(page, 0) : false;
}

// Scoped to the post's own social counts. A page-wide scan picks up sidebar modules
// and recommended posts, which silently inflates the reported total.
async function readDisplayedTotal(page) {
  const scoped = await page.evaluate(() => {
    const root = document.querySelector('main') || document.body;
    const selectors = [
      '.social-details-social-counts__comments',
      '.social-details-social-counts__item--right-aligned',
      'button[aria-label*="comment" i]',
      'a[aria-label*="comment" i]',
    ];

    for (const selector of selectors) {
      for (const node of root.querySelectorAll(selector)) {
        const label = `${node.getAttribute('aria-label') || ''} ${node.innerText || ''}`;
        const match = label.match(/(\d[\d,.]*\s*[KMB]?)\s+comments?\b/i);
        if (match) return match[1];
      }
    }
    return '';
  }).catch(() => '');

  if (scoped) return parseCompactNumber(scoped);

  const body = await page.locator('body').innerText().catch(() => '');
  const match = body.match(/(\d[\d,.]*\s*[KMB]?)\s+comments?\b/i);
  return match ? parseCompactNumber(match[1]) : 0;
}

async function readActivityId(page, fallbackId) {
  const urn = await page.evaluate(() => {
    const node = document.querySelector('[data-urn^="urn:li:activity:"], [data-id^="urn:li:activity:"]');
    return node?.getAttribute('data-urn') || node?.getAttribute('data-id') || '';
  }).catch(() => '');

  const match = String(urn).match(/urn:li:activity:(\d+)/);
  return match ? match[1] : fallbackId;
}

function activityIdFromRecords(records, fallbackId) {
  for (const record of records) {
    let source = `${record.dataId || ''} ${record.url || ''}`;
    try { source = decodeURIComponent(source); } catch {}
    const match = source.match(/urn:li:comment:\((?:urn:li:)?activity:(\d+),/);
    if (match) return match[1];
  }
  return fallbackId;
}

async function extractDomRecords(page) {
  return page.locator(COMMENT_SELECTOR).evaluateAll((nodes, config) => {
    const commentSelector = config.commentSelector;
    const timePattern = new RegExp(config.timeSource, config.timeFlags);

    // Every lookup below is confined to the comment's own subtree. Without this,
    // a nested reply supplies its parent's headline, reaction count, or Edited flag.
    function ownNode(element, selector) {
      for (const node of element.querySelectorAll(selector)) {
        if (node.closest(commentSelector) === element) return node;
      }
      return null;
    }

    function ownText(element) {
      const clone = element.cloneNode(true);
      for (const nested of clone.querySelectorAll(commentSelector)) nested.remove();
      return clone.textContent || '';
    }

    function textFrom(element, selectors) {
      for (const selector of selectors) {
        const value = ownNode(element, selector)?.innerText?.replace(/\s+/g, ' ').trim();
        if (value) return value;
      }
      return '';
    }

    function attrFrom(element, selectors, attributes) {
      for (const selector of selectors) {
        const target = ownNode(element, selector);
        if (!target) continue;
        for (const attribute of attributes) {
          const value = target.getAttribute(attribute);
          if (value) return value;
        }
      }
      return '';
    }

    // A comment URN's parent is whichever entity the post is: activity, ugcPost, or share.
    // Matching only "activity" drops every comment on a ugcPost.
    function commentIdFrom(value) {
      if (!value) return null;
      let text = String(value);
      try { text = decodeURIComponent(text); } catch {}
      const patterns = [
        /urn:li:comment:\([^,()]+,(\d+)\)/,
        /urn:li:fsd_comment:\((\d+),/,
        /commentUrn=[^&]*?(\d{10,})/,
      ];
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match[1];
      }
      return null;
    }

    function parentUrnFrom(value) {
      if (!value) return '';
      let text = String(value);
      try { text = decodeURIComponent(text); } catch {}
      const match = text.match(/urn:li:comment:\((?:urn:li:)?(\w+):(\d+),/);
      return match ? `${match[1]}:${match[2]}` : '';
    }

    function ownIdentifier(element) {
      const values = [
        element.getAttribute('data-id'),
        element.getAttribute('data-urn'),
        element.id,
      ];
      for (const value of values) {
        const id = commentIdFrom(value);
        if (id) return { id, value };
      }

      const href = ownNode(element, 'a[href*="commentUrn"]')?.getAttribute('href') || '';
      const hrefId = commentIdFrom(href);
      if (hrefId) return { id: hrefId, value: href };

      return { id: null, value: values.find(Boolean) || '' };
    }

    function parentIdentifier(element, ownId) {
      let parent = element.parentElement;
      while (parent) {
        if (parent.matches?.(commentSelector)) {
          const id = ownIdentifier(parent).id;
          if (id && id !== ownId) return id;
        }
        parent = parent.parentElement;
      }
      return null;
    }

    // comments-comment-meta__data labels both the connection degree ("• 3rd+") and the
    // time ("3d"). Candidates are validated against a time pattern instead of trusted by class.
    function pickTime(element) {
      const selectors = [
        '.comments-comment-meta__info .comments-comment-meta__data',
        '.comments-comment-meta__info',
        '.comments-comment-item__timestamp',
        'time',
        '.comments-comment-meta__data',
      ];

      for (const selector of selectors) {
        for (const node of element.querySelectorAll(selector)) {
          if (node.closest(commentSelector) !== element) continue;
          const value = (node.innerText || node.textContent || '')
            .replace(/\s+/g, ' ')
            .replace(/^[•·]\s*/, '')
            .trim();
          if (timePattern.test(value)) return value;
        }
      }
      return '';
    }

    function pickImage(element) {
      const selectors = [
        '.comments-comment-meta__image-link img',
        'img.comments-comment-item__profile-picture',
        'img[class*="EntityPhoto"]',
        'img[class*="profile-photo"]',
        'img',
      ];
      for (const selector of selectors) {
        const image = ownNode(element, selector);
        const source = image?.currentSrc || image?.src || image?.getAttribute('data-delayed-url') || '';
        if (source && !source.startsWith('data:') && !/\/aero-v1\/sc\//.test(source)) return source;
      }
      return '';
    }

    return nodes.map(element => {
      const identifier = ownIdentifier(element);
      if (!identifier.id) return null;

      const authorLink = ownNode(
        element,
        '.comments-comment-meta__description-container, .comments-comment-meta__image-link, .comments-post-meta__actor-link, a[href*="linkedin.com/in/"], a[href^="/in/"], a[href*="linkedin.com/company/"], a[href^="/company/"]'
      );
      const subtreeText = ownText(element);

      const profileUrn = attrFrom(
        element,
        ['[data-entity-urn*="profile"]', '[data-urn*="profile"]', '[data-entity-urn*="member"]'],
        ['data-entity-urn', 'data-urn']
      );
      const profileIdMatch = profileUrn.match(/urn:li:(?:fsd_profile|member|person):([^,)]+)/);

      return {
        comment_id: identifier.id,
        dataId: identifier.value,
        parentUrn: parentUrnFrom(identifier.value),
        parent_id: parentIdentifier(element, identifier.id),
        text: textFrom(element, [
          '.comments-comment-item__main-content',
          '.comments-comment-entity__content',
          '.comments-comment-item-content-body',
          '[data-test-comment-text]',
          '.update-components-text',
        ]),
        displayedTime: pickTime(element),
        isEdited: /\bEdited\b/i.test(subtreeText),
        isPinned: /\bPinned\b/i.test(subtreeText),
        authorName: textFrom(element, [
          '.comments-post-meta__name-text',
          '.comments-comment-meta__description-title',
          '[data-test-comment-author]',
        ]) || authorLink?.innerText || '',
        authorHeadline: textFrom(element, [
          '.comments-post-meta__headline',
          '.comments-comment-meta__description-subtitle',
          '[data-test-comment-headline]',
        ]),
        // The raw href carries ?miniProfileUrn=urn:li:fsd_profile:ACoAA... — the internal
        // profile ID. schema.js reads it before the URL is normalized and the query dropped.
        profileUrlRaw: authorLink?.getAttribute('href') || '',
        profileUrl: authorLink?.href || '',
        profileId: profileIdMatch?.[1] || null,
        profilePicture: pickImage(element),
        // LinkedIn suffixes these classes (…reactions-count--cr), so match on substring.
        totalReactions: textFrom(element, [
          '[class*="comments-comment-social-bar__reactions-count"]',
          'button[aria-label*="reaction" i]',
          'button[aria-label*="like" i]',
        ]),
        replyCount: textFrom(element, [
          '[class*="comments-comment-social-bar__replies-count"]',
          'button[aria-label*="repl" i]',
        ]),
        url: attrFrom(element, ['a[href*="commentUrn"]'], ['href']),
      };
    }).filter(Boolean);
  }, {
    commentSelector: COMMENT_SELECTOR,
    timeSource: TIME_LABEL_PATTERN.source,
    timeFlags: TIME_LABEL_PATTERN.flags,
  });
}

function nestComments(records, postId, totalComments, maxComments, log = () => {}) {
  const bestRecords = new Map();
  for (const record of records) {
    if (!record.comment_id) continue;
    const existing = bestRecords.get(record.comment_id);
    if (!existing || recordQuality(record) > recordQuality(existing)) {
      bestRecords.set(record.comment_id, record);
    }
  }

  const unique = new Map();
  let skipped = 0;
  for (const record of bestRecords.values()) {
    try {
      unique.set(record.comment_id, {
        parentId: record.parent_id || null,
        comment: createComment(record, postId, totalComments),
      });
    } catch (error) {
      skipped++;
      log(`Skipping an unrecognized comment: ${error.message}`);
    }
  }

  const topLevel = [];
  for (const { parentId, comment } of unique.values()) {
    const parent = parentId ? unique.get(parentId) : null;
    if (parent && parent.comment.comment_id !== comment.comment_id) {
      parent.comment.replies.push(comment);
      parent.comment.stats.comments = Math.max(parent.comment.stats.comments, parent.comment.replies.length);
    } else {
      topLevel.push(comment);
    }
  }

  return { comments: topLevel.slice(0, maxComments), skipped };
}

function buildReport({ postId, activityId, url, displayedTotal, sort, sortApplied, loading, comments, skipped }) {
  const replies = countReplies(comments);
  const totalRecords = comments.length + replies;
  // LinkedIn's own counter includes replies, so completeness compares against total records.
  const complete = displayedTotal ? totalRecords >= displayedTotal : null;

  return {
    post_id: activityId || postId,
    input_post_id: postId,
    post_url: url,
    displayed_total_comments: displayedTotal || null,
    top_level_loaded: comments.length,
    replies_loaded: replies,
    total_records: totalRecords,
    sort_requested: sort,
    sort_applied: sortApplied,
    stop_reason: loading?.stopReason || 'no-comments',
    loading_rounds: loading?.rounds || 0,
    skipped_records: skipped,
    complete,
    scraped_at: new Date().toISOString(),
  };
}

function recordQuality(record) {
  return String(record.text || '').length +
    (record.profileUrl ? 100 : 0) +
    (record.authorName ? 50 : 0) +
    (record.parent_id ? 10 : 0);
}

function countReplies(comments) {
  return comments.reduce((sum, comment) => sum + comment.replies.length + countReplies(comment.replies), 0);
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

module.exports = {
  COMMENT_SELECTOR,
  REPLY_BUTTON_PATTERN,
  MORE_COMMENTS_PATTERN,
  SEE_MORE_TEXT_PATTERN,
  TIME_LABEL_PATTERN,
  scrapeWithBrowser,
  extractDomRecords,
  nestComments,
  buildReport,
  countReplies,
};
