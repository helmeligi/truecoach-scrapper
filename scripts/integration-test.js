const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { extractTrueCoachData } = require("../src/truecoachExtractor");

dotenv.config({ path: path.join(process.cwd(), ".env.local") });

async function main() {
  const email = process.env.TRUECOACH_EMAIL;
  const password = process.env.TRUECOACH_PASSWORD;
  const headless = process.env.TRUECOACH_HEADLESS === "1";
  const maxPages = Number(process.env.TRUECOACH_MAX_PAGES || 20);
  const workoutLimit = parseLimit(process.env.TRUECOACH_WORKOUT_LIMIT);

  if (!email || !password) {
    throw new Error(
      "Missing TRUECOACH_EMAIL or TRUECOACH_PASSWORD. Put them in .env.local or the shell environment.",
    );
  }

  const logLines = [];
  const log = (message) => {
    const line = `[${new Date().toISOString()}] ${message}`;
    logLines.push(line);
    console.log(line);
  };

  log("Starting live TrueCoach integration test.");

  const result = await extractTrueCoachData({
    email,
    password,
    headless,
    keepBrowserOpen: false,
    maxPages,
    workoutLimit,
    onProgress: log,
  });

  const outDir = path.join(process.cwd(), "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(
    outDir,
    `integration-result-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );

  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        summary: result.summary,
        warnings: result.warnings,
        workouts: result.workouts,
        capturedResponses: result.capturedResponses,
      },
      null,
      2,
    ),
    "utf8",
  );

  log(`Integration test finished. Result written to ${outPath}`);
}

function parseLimit(value) {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
