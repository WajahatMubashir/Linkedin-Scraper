const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PROFILE_DIR = path.join(PROJECT_ROOT, '.data', 'linkedin-browser-profile');

function chromeCandidates() {
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }

  if (process.platform === 'win32') {
    return [
      path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
  }

  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function findChrome() {
  return chromeCandidates().find(candidate => candidate && fs.existsSync(candidate));
}

function resolveProfileDir(profileDir) {
  return path.resolve(profileDir || process.env.LINKEDIN_BROWSER_PROFILE || DEFAULT_PROFILE_DIR);
}

async function launchLinkedInContext(options = {}) {
  const profileDir = resolveProfileDir(options.profileDir);
  fs.mkdirSync(profileDir, { recursive: true });

  const executablePath = options.executablePath || process.env.CHROME_PATH || findChrome();
  if (!executablePath) {
    throw new Error(
      'Google Chrome, Microsoft Edge, or Chromium was not found. Install Chrome or set CHROME_PATH to its executable.'
    );
  }

  try {
    const context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: Boolean(options.headless),
      viewport: { width: 1440, height: 1000 },
      locale: 'en-US',
      args: ['--disable-notifications'],
    });

    return { context, profileDir, executablePath };
  } catch (error) {
    if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(error.message)) {
      throw new Error(
        `The scraper browser profile is already in use (${profileDir}). Close the scraper Chrome window and try again.`
      );
    }
    throw error;
  }
}

async function hasLinkedInSession(context) {
  const cookies = await context.cookies('https://www.linkedin.com');
  return cookies.some(cookie => cookie.name === 'li_at' && cookie.value);
}

module.exports = {
  DEFAULT_PROFILE_DIR,
  findChrome,
  resolveProfileDir,
  launchLinkedInContext,
  hasLinkedInSession,
};
