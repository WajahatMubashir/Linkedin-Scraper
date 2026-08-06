#!/usr/bin/env node

const { Command, InvalidArgumentError } = require('commander');
const path = require('path');
const { scrapeWithBrowser } = require('./browser-scraper');
const { collectEngagers, writeEngagersCsv, todayStamp, describeCompleteness } = require('./output');
const { normalizePostInput } = require('./utils');

const program = new Command();

program
  .name('linkedin-comments')
  .description('Export the people who commented on one or more LinkedIn posts into a single deduplicated CSV')
  .version('3.0.0')
  .argument('[urls...]', 'One or more LinkedIn post URLs or numeric activity IDs')
  .option('-u, --url <url...>', 'One or more LinkedIn post URLs or numeric activity IDs')
  .option('-o, --output <path>', 'CSV output path; defaults to output/{post_id}.csv for one post, output/linkedin-engagers-{date}.csv for several')
  .option('-s, --sort <order>', 'recent or relevant', value => parseChoice(value, ['recent', 'relevant']), 'recent')
  .option('--max-comments <number>', 'Maximum top-level comments to return', positiveInteger, 1000)
  .option('--max-rounds <number>', 'Maximum browser loading rounds', positiveInteger, 120)
  .option('--timeout <ms>', 'Page navigation timeout in milliseconds', positiveInteger, 120000)
  .option('-p, --profile <path>', 'Custom dedicated browser profile directory')
  .option('--headless', 'Run Chrome without a visible window (less reliable)', false)
  .option('--guest', 'Try without a saved LinkedIn login (best effort only)', false)
  .option('-v, --verbose', 'Print progress to stderr', false)
  .action(async (urlArguments, options) => {
    const inputs = [...(options.url || []), ...(urlArguments || [])].map(value => value.trim()).filter(Boolean);
    if (!inputs.length) throw new InvalidArgumentError('Provide at least one LinkedIn post URL or activity ID.');

    const groups = [];
    const failures = [];
    let scanned = 0;

    // One unreachable post must not discard the ones that already scraped cleanly.
    for (const [index, input] of inputs.entries()) {
      console.log(`Post ${index + 1} of ${inputs.length}: ${input}`);
      try {
        const { comments, report } = await scrapeWithBrowser(input, {
          maxComments: options.maxComments,
          maxRounds: options.maxRounds,
          timeout: options.timeout,
          sort: options.sort,
          profileDir: options.profile,
          headless: options.headless,
          guest: options.guest,
          verbose: options.verbose,
        });
        groups.push(comments);
        scanned += report.total_records;
        console.log(`  ${describeCompleteness(report)}`);
      } catch (error) {
        failures.push({ input, message: error.message });
        console.error(`  Skipped: ${error.message}`);
      }
    }

    if (!groups.length) {
      throw new Error(`No posts could be scraped.\n${failures.map(f => `- ${f.input}: ${f.message}`).join('\n')}`);
    }

    const scrapedDate = todayStamp();
    const engagers = collectEngagers(groups);
    const file = writeEngagersCsv(resolveCsvPath(options.output, inputs, scrapedDate), engagers, scrapedDate);

    console.log(`\nScanned ${scanned} comments across ${groups.length} of ${inputs.length} posts.`);
    console.log(`Exported ${engagers.length} unique people (${scanned - engagers.length} duplicate rows collapsed).`);
    console.log(`Saved: ${file}`);
  });

// A single post keeps its own ID as the filename; a batch is named for the day it ran.
function resolveCsvPath(outputPath, inputs, scrapedDate) {
  if (outputPath) {
    const requested = path.resolve(outputPath);
    return path.extname(requested).toLowerCase() === '.csv' ? requested : `${requested}.csv`;
  }

  let name = `linkedin-engagers-${scrapedDate}.csv`;
  if (inputs.length === 1) {
    try {
      name = `${normalizePostInput(inputs[0]).postId}.csv`;
    } catch {
      // An unparseable single URL falls back to the dated name.
    }
  }
  return path.resolve(process.cwd(), 'output', name);
}

function parseChoice(value, choices) {
  const normalized = String(value).toLowerCase();
  if (!choices.includes(normalized)) {
    throw new InvalidArgumentError(`Expected one of: ${choices.join(', ')}.`);
  }
  return normalized;
}

function positiveInteger(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new InvalidArgumentError('Expected a positive integer.');
  return number;
}

program.parseAsync(process.argv).catch(error => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
