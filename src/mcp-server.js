#!/usr/bin/env node

const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const z = require('zod/v4');
const { scrapeWithBrowser } = require('./browser-scraper');
const { collectEngagers, writeEngagersCsv, todayStamp, describeCompleteness } = require('./output');
const { normalizePostInput } = require('./utils');
const { resolveProfileDir } = require('./browser-session');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PREVIEW_LIMIT = 5;

const server = new McpServer({
  name: 'local-linkedin-comments',
  version: '3.0.0',
});

server.registerTool('scrape_linkedin_posts', {
  title: 'Scrape LinkedIn post engagers',
  description: 'Use the locally saved browser session to export the people who commented on one or more LinkedIn posts. Every post in the call is pooled into a single CSV, deduplicated so each person appears exactly once, with the columns author_name, author_headline, author_profile_id, author_profile_url, and scraped_date.',
  inputSchema: {
    post_urls: z.union([z.string(), z.array(z.string()).min(1)])
      .describe('One LinkedIn post URL or activity ID, or an array of them. All posts land in one CSV.'),
    max_comments: z.number().int().positive().max(5000).default(1000).describe('Per post'),
    max_rounds: z.number().int().positive().max(500).default(120).describe('Safety ceiling on comment-loading rounds, per post'),
    timeout: z.number().int().positive().max(600000).default(120000).describe('Page navigation timeout in milliseconds'),
    sort: z.enum(['recent', 'relevant']).default('recent').describe('Most recent captures more of the thread than LinkedIn\'s default Most relevant'),
    output_path: z.string().optional().describe('Optional path for the CSV, relative to this project unless absolute'),
    headless: z.boolean().default(false).describe('Run without a visible browser. Visible mode is more reliable.'),
  },
}, async ({ post_urls, max_comments, max_rounds, timeout, sort, output_path, headless }) => {
  const urls = (Array.isArray(post_urls) ? post_urls : [post_urls])
    .map(url => String(url).trim())
    .filter(Boolean);

  if (!urls.length) {
    return { isError: true, content: [{ type: 'text', text: 'Provide at least one LinkedIn post URL.' }] };
  }

  const progress = message => console.error(`[linkedin-comments] ${message}`);
  const groups = [];
  const posts = [];
  const failures = [];

  // One bad URL in a batch must not cost the posts that scraped cleanly, so each failure is
  // recorded and the run continues.
  for (const [index, url] of urls.entries()) {
    progress(`Post ${index + 1} of ${urls.length}: ${url}`);
    try {
      const { comments, report } = await scrapeWithBrowser(url, {
        maxComments: max_comments,
        maxRounds: max_rounds,
        timeout,
        sort,
        headless,
        verbose: true,
        logger: progress,
      });
      groups.push(comments);
      posts.push({
        post_url: url,
        post_id: report.input_post_id,
        records: report.total_records,
        completeness: describeCompleteness(report),
      });
    } catch (error) {
      failures.push({ post_url: url, error: error.message });
      progress(`Skipped ${url}: ${error.message}`);
    }
  }

  if (!posts.length) {
    return {
      isError: true,
      content: [{ type: 'text', text: `No posts could be scraped.\n${failures.map(f => `- ${f.post_url}: ${f.error}`).join('\n')}` }],
    };
  }

  try {
    const scrapedDate = todayStamp();
    const engagers = collectEngagers(groups);
    const file = writeEngagersCsv(resolveCsvPath(output_path, urls, scrapedDate), engagers, scrapedDate);
    const totalRecords = posts.reduce((sum, post) => sum + post.records, 0);

    const result = {
      file,
      people: engagers.length,
      duplicatesCollapsed: totalRecords - engagers.length,
      commentsScanned: totalRecords,
      postsRequested: urls.length,
      postsScraped: posts.length,
      scrapedDate,
      posts,
      failures,
      preview: engagers.slice(0, PREVIEW_LIMIT),
    };

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});

// A single post keeps its own ID as the filename; a batch is named for the day it ran.
function resolveCsvPath(outputPath, urls, scrapedDate) {
  if (outputPath) {
    const requested = path.resolve(PROJECT_ROOT, outputPath);
    return path.extname(requested).toLowerCase() === '.csv' ? requested : `${requested}.csv`;
  }

  let name = `linkedin-engagers-${scrapedDate}.csv`;
  if (urls.length === 1) {
    try {
      name = `${normalizePostInput(urls[0]).postId}.csv`;
    } catch {
      // An unparseable single URL falls back to the dated name.
    }
  }
  return path.resolve(PROJECT_ROOT, 'output', name);
}

server.registerTool('linkedin_scraper_setup_help', {
  title: 'LinkedIn scraper setup help',
  description: 'Show the local login profile location and the command required to create or refresh it.',
  inputSchema: {},
}, async () => {
  const help = {
    profileDirectory: resolveProfileDir(),
    command: `cd ${JSON.stringify(PROJECT_ROOT)} && npm run setup`,
    note: 'Run the command in a normal terminal. Sign in only in the Chrome window that opens; the scraper does not ask for or print your credentials.',
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(help, null, 2) }],
    structuredContent: help,
  };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Local LinkedIn comments MCP server is ready.');
}

main().catch(error => {
  console.error(`MCP server failed: ${error.message}`);
  process.exit(1);
});
