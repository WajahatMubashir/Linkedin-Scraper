#!/usr/bin/env node

const { Command } = require('commander');
const { launchLinkedInContext, hasLinkedInSession } = require('./browser-session');
const { sleep } = require('./utils');

const program = new Command();

program
  .name('linkedin-comments-setup')
  .description('Open a dedicated Chrome profile and save a LinkedIn login locally')
  .option('-p, --profile <path>', 'Custom browser profile directory')
  .option('--timeout <seconds>', 'How long to wait for login', '600')
  .action(async options => {
    const timeoutSeconds = Number(options.timeout);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 30) {
      throw new Error('--timeout must be at least 30 seconds.');
    }

    const { context, profileDir } = await launchLinkedInContext({ profileDir: options.profile });
    const page = context.pages()[0] || await context.newPage();

    console.log(`Dedicated browser profile: ${profileDir}`);
    console.log('Sign in to LinkedIn in the Chrome window. Your password and 2FA codes are not read by this tool.');
    console.log(`Waiting up to ${timeoutSeconds} seconds...`);

    await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });

    const deadline = Date.now() + timeoutSeconds * 1000;
    while (Date.now() < deadline) {
      if (await hasLinkedInSession(context)) {
        console.log('LinkedIn session detected. Setup is complete.');
        await context.close();
        return;
      }
      await sleep(1000);
    }

    await context.close();
    throw new Error('Timed out before a LinkedIn session was detected. Run npm run setup and try again.');
  });

program.parseAsync(process.argv).catch(error => {
  console.error(`Setup failed: ${error.message}`);
  process.exit(1);
});
