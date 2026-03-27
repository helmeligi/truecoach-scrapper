# TrueCoach Desktop Extractor

Electron desktop app that signs into a TrueCoach account with Playwright, saves a reusable authenticated session on your machine, and writes JSON/CSV exports.

## What it does

- Opens as a desktop app.
- Signs in with your supplied account the first time.
- Saves Playwright browser auth state locally for one-click reruns.
- Captures relevant JSON responses related to workouts, sessions, exercises, and results.
- Writes:
  - a full JSON export
  - a workouts CSV
  - an exercise results CSV
  - an LLM review CSV with workout and exercise data flattened into one sheet
  - a screenshot for each extracted workout named `Year_Month_Day_Title.png`

## Client interface note

- This build is tuned for the TrueCoach client web experience.
- It starts from `https://app.truecoach.co/` and probes workout, past/history, and profile-style views to capture assigned workouts plus logged results.
- If your account lands on a different client route after login, run the initial session creation with the browser visible so the saved session can settle on the right pages.

## Important limits

- This is not using an official public TrueCoach export API for normal accounts.
- It relies on browser automation plus captured app responses, so UI/API changes on TrueCoach can break extraction.
- If your account uses MFA, SSO, or CAPTCHA, create the session with the browser visible instead of headless mode.
- In desktop mode, credentials are stored encrypted locally using Electron `safeStorage` so the app can reauthenticate automatically if the saved browser session expires.
- Saved sessions are stored as browser auth state under Electron user data on this machine.
- If you run the plain Node server instead of the desktop app, encrypted credential storage is not available.

## Setup

```bash
npm install
npm run install:browsers
npm run desktop
```

## Live integration test

Do not put credentials in chat. Instead:

```bash
copy .env.example .env.local
```

Then fill in `TRUECOACH_EMAIL` and `TRUECOACH_PASSWORD` in `.env.local` and run:

```bash
npm run test:integration
```

The script uses the same extractor as the desktop app and writes a diagnostic result JSON into `tmp/`.

## CLI mode

For quick testing from `cmd` or PowerShell, fill in `.env.local` and run:

```bash
npm run cli
```

This writes exports into `cli-exports/` in the repo folder.
Each CLI run gets its own folder with JSON, CSVs, and a `screenshots/` subfolder.

## Output

Each desktop export run is written into its own folder under the Electron app data directory, with JSON, CSVs, and screenshots grouped together.
Saved sessions are written there as well.

## Notes on official access

TrueCoach's help center documents a Zapier integration for Pro-and-up coach plans that uses an API key in the app's Integrations settings. For a direct supported integration, that route is preferable when it exposes the data you need.
