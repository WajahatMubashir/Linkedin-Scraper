# LinkedIn Post Engagements Scraper

Export the people who commented on one or more LinkedIn posts into a single, deduplicated CSV.

The scraper drives a real Chrome window using a dedicated browser profile stored on the local machine. There is no API key, no third-party service, and no password handling: sign in once in the Chrome window it opens, and the saved session is reused on every later run.

## What You Get

One CSV per run, no matter how many posts are passed:

| Column | Description |
|---|---|
| `author_name` | Display name on the commenter profile |
| `author_headline` | Profile headline as shown on the comment |
| `author_profile_id` | LinkedIn internal profile ID, or the public slug when no internal ID is present |
| `author_profile_url` | Clean profile URL, with tracking parameters stripped |
| `scraped_date` | Date the run captured the profile, as `YYYY-MM-DD` |

Every person appears exactly once. Somebody who commented five times on one post and once on another still produces a single row, deduplicated on `author_profile_id` across the whole run.

## Requirements

- Node.js 18 or newer, which includes npm
- Google Chrome, installed normally
- A LinkedIn account, signed in once during setup

The scraper uses the Chrome already installed on the machine, so no extra browser download is needed.

## Install

Clone the repository and install dependencies. The steps are the same on both platforms; only the shell differs.

**macOS (Terminal)**

```bash
git clone https://github.com/WajahatMubashir/Linkedin-Scraper.git
cd Linkedin-Scraper
npm install
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/WajahatMubashir/Linkedin-Scraper.git
cd Linkedin-Scraper
npm install
```

## Sign In Once

```bash
npm run setup
```

A Chrome window opens on the LinkedIn login page. Sign in there, including any two-factor step. The window closes on its own once the session is detected.

The login is saved to `.data/linkedin-browser-profile/` inside the project folder. That directory is excluded from Git and must never be committed or shared, because it holds an authenticated LinkedIn session. Repeat this step if the session expires or the scraper reports that no login was found.

## Run It

Pass one post URL, or several separated by spaces:

```bash
npm start -- "https://www.linkedin.com/posts/example-post-abc123"
```

```bash
npm start -- "https://www.linkedin.com/posts/first-post-abc" "https://www.linkedin.com/posts/second-post-def" "https://www.linkedin.com/posts/third-post-ghi"
```

Always quote each URL. LinkedIn URLs contain characters that PowerShell and Bash otherwise treat as syntax.

Chrome opens and works through each post in turn, expanding comment threads and replies. Leave the window alone while it runs; closing it early ends that post's capture.

### Where the File Lands

| Run | Default output |
|---|---|
| One post | `output/{post_id}.csv` |
| Several posts | `output/linkedin-engagers-{date}.csv` |

Choose a path with `--output`:

```bash
npm start -- "https://www.linkedin.com/posts/example" --output "output/campaign-list.csv"
```

A second run on the same day overwrites the dated file, so pass `--output` when both result sets need to be kept.

### Options

| Option | Default | Purpose |
|---|---|---|
| `-o, --output <path>` | see table above | Path for the CSV |
| `-s, --sort <order>` | `recent` | `recent` or `relevant`. Most recent reaches further down long threads |
| `--max-comments <n>` | `1000` | Ceiling on top-level comments per post |
| `--max-rounds <n>` | `120` | Safety ceiling on comment-loading rounds per post |
| `--timeout <ms>` | `120000` | Page navigation timeout |
| `-p, --profile <path>` | project `.data` folder | Alternate browser profile directory |
| `--headless` | off | Run without a visible window. Less reliable, so prefer the visible run |
| `-v, --verbose` | off | Print progress to stderr |

If one URL in a batch fails, the run reports it and continues, and the posts that succeeded are still written to the CSV.

## Use It From Claude Code

The project also ships an MCP server, which exposes the scraper as a tool named `scrape_linkedin_posts`.

**macOS**

```bash
claude mcp add linkedin-comments -- node "/absolute/path/to/Linkedin-Scraper/src/mcp-server.js"
```

**Windows**

```powershell
claude mcp add linkedin-comments -- node "C:\absolute\path\to\Linkedin-Scraper\src\mcp-server.js"
```

To configure it by file instead, add this to `.mcp.json` and use double backslashes in Windows paths:

```json
{
  "mcpServers": {
    "linkedin-comments": {
      "command": "node",
      "args": ["/absolute/path/to/Linkedin-Scraper/src/mcp-server.js"]
    }
  }
}
```

Restart Claude Code after adding or changing the server. Then ask it to scrape one or more post URLs, and pass `post_urls` as a list to pool every post into a single CSV.

## Windows and macOS Differences

Everything above works the same way on both systems. These are the only points that differ.

- **Chrome detection.** On macOS the scraper looks for Google Chrome, Microsoft Edge, then Chromium in `/Applications`. On Windows it checks the standard Chrome install locations under Program Files and Local App Data, so Windows Edge users need to set `CHROME_PATH`
- **Setting an environment variable.** On macOS use `export CHROME_PATH="/path/to/chrome"`, and in PowerShell use `$env:CHROME_PATH="C:\path\to\chrome.exe"`
- **Paths in config files.** Escape Windows backslashes in JSON, as in `C:\\Users\\Name\\Linkedin-Scraper`, or use forward slashes
- **Folder names with spaces.** Quote the whole path on both systems, though it comes up more often on Windows

## Troubleshooting

**"No LinkedIn login was found"** — the saved session expired. Run `npm run setup` again.

**"Google Chrome, Microsoft Edge, or Chromium was not found"** — install Chrome, or point the scraper at an existing browser with `CHROME_PATH`.

**"The scraper browser profile is already in use"** — a previous scraper window is still open. Close it and rerun.

**"This LinkedIn post is unavailable"** — the post was deleted, is private, or is restricted to people the signed-in account cannot reach. Open the URL in a normal browser to confirm.

**"No recognizable comment elements were found"** — usually a post with no comments, or comments restricted by the author. If it happens on a post that clearly has comments, LinkedIn has likely changed its markup.

**The export says PARTIAL** — the run stopped at `--max-comments` or `--max-rounds`. Raise the relevant limit and rerun.

## Tests

```bash
npm test
```

## Notes and Limits

- The scraper captures only what the signed-in account can already see in a browser. It does not bypass privacy settings, paywalls, or login walls
- Comment loading depends on LinkedIn markup, which changes from time to time. The run report states plainly whether a capture is complete or partial, rather than presenting a partial export as finished
- Exported rows are personal data about real people. Store the CSV files accordingly and handle them in line with LinkedIn terms and any privacy rules that apply. The `output/` folder is excluded from Git for this reason
- Run at a sensible pace. Large batches in quick succession look like automated activity to LinkedIn

## License

MIT
