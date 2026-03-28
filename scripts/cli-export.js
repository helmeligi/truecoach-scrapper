const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { stringify } = require("csv-stringify/sync");
const { extractTrueCoachData } = require("../src/truecoachExtractor");

dotenv.config({ path: path.join(process.cwd(), ".env.local") });

async function main() {
  const email = process.env.TRUECOACH_EMAIL;
  const password = process.env.TRUECOACH_PASSWORD;
  const headless = process.env.TRUECOACH_HEADLESS === "1";
  const maxPages = Number(process.env.TRUECOACH_MAX_PAGES || 20);
  const workoutLimit = parseLimit(process.env.TRUECOACH_WORKOUT_LIMIT);
  const rootOutputDir = path.join(process.cwd(), "cli-exports");

  if (!email || !password) {
    throw new Error(
      "Missing TRUECOACH_EMAIL or TRUECOACH_PASSWORD in .env.local.",
    );
  }

  fs.mkdirSync(rootOutputDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputDir = path.join(rootOutputDir, timestamp);
  fs.mkdirSync(outputDir, { recursive: true });
  const progressState = createProgressState();

  const result = await extractTrueCoachData({
    email,
    password,
    headless,
    keepBrowserOpen: false,
    maxPages,
    workoutLimit,
    artifactDir: outputDir,
    captureScreenshots: true,
    onProgress: (message, progress) => {
      updateProgressState(progressState, message, progress);
      renderProgress(progressState);
    },
  });

  finishProgress(progressState);

  const jsonPath = path.join(outputDir, "truecoach-export.json");
  const workoutsCsvPath = path.join(outputDir, "truecoach-workouts.csv");
  const exerciseCsvPath = path.join(outputDir, "truecoach-exercise-results.csv");
  const llmCsvPath = path.join(outputDir, "truecoach-llm-review.csv");

  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2), "utf8");
  fs.writeFileSync(workoutsCsvPath, buildWorkoutsCsv(result.workouts), "utf8");
  fs.writeFileSync(exerciseCsvPath, buildExerciseCsv(result.workouts), "utf8");
  fs.writeFileSync(llmCsvPath, buildLlmReviewCsv(result.workouts), "utf8");

  console.log("");
  console.log("Export complete.");
  console.log(`Folder: ${outputDir}`);
  console.log(`JSON: ${jsonPath}`);
  console.log(`Workouts CSV: ${workoutsCsvPath}`);
  console.log(`Exercise CSV: ${exerciseCsvPath}`);
  console.log(`LLM review CSV: ${llmCsvPath}`);
  console.log(`Screenshots: ${path.join(outputDir, "screenshots")}`);
  console.log(`Workouts exported: ${result.summary.workoutCount}`);
  console.log(`Total workouts found: ${result.summary.totalWorkoutCount}`);
}

function buildWorkoutsCsv(workouts) {
  return stringify(workouts.map((workout) => ({
    ...workout,
    commentsText: flattenComments(workout.comments),
    exerciseDetailsText: flattenExerciseDetails(workout.exercises),
  })), {
    header: true,
    columns: [
      "id",
      "title",
      "date",
      "completed",
      "completedAt",
      "notes",
      "exerciseCount",
      "commentCount",
      "commentsText",
      "exerciseDetailsText",
      "source",
    ],
  });
}

function buildExerciseCsv(workouts) {
  const rows = workouts.flatMap((workout) =>
    (workout.exercises || []).map((exercise) => ({
      workoutId: workout.id,
      workoutTitle: workout.title,
      workoutDate: workout.date,
      exerciseName: exercise.name,
      instruction: exercise.instruction,
      originalCoachDescription: exercise.originalCoachDescription,
      originalResult: exercise.originalResult,
      resultSummary: exercise.resultSummary,
      sets: exercise.sets,
      reps: exercise.reps,
      rounds: exercise.rounds,
      weight: exercise.weight,
      duration: exercise.duration,
      distance: exercise.distance,
      source: exercise.source,
    })),
  );

  return stringify(rows, {
    header: true,
    columns: [
      "workoutId",
      "workoutTitle",
      "workoutDate",
      "exerciseName",
      "instruction",
      "originalCoachDescription",
      "originalResult",
      "resultSummary",
      "sets",
      "reps",
      "rounds",
      "weight",
      "duration",
      "distance",
      "source",
    ],
  });
}

function buildLlmReviewCsv(workouts) {
  const rows = workouts.flatMap((workout) =>
    (workout.exercises || []).map((exercise) => ({
      workoutId: workout.id,
      workoutTitle: workout.title,
      workoutDate: workout.date,
      workoutCompleted: workout.completed,
      workoutCompletedAt: workout.completedAt,
      workoutNotes: workout.notes,
      workoutExerciseCount: workout.exerciseCount,
      workoutCommentCount: workout.commentCount,
      workoutCommentsText: flattenComments(workout.comments),
      workoutSource: workout.source,
      exerciseName: exercise.name,
      exerciseInstruction: exercise.instruction,
      exerciseOriginalCoachDescription: exercise.originalCoachDescription,
      exerciseOriginalResult: exercise.originalResult,
      exerciseResultSummary: exercise.resultSummary,
      exerciseSets: exercise.sets,
      exerciseReps: exercise.reps,
      exerciseRounds: exercise.rounds,
      exerciseWeight: exercise.weight,
      exerciseDuration: exercise.duration,
      exerciseDistance: exercise.distance,
      exerciseSource: exercise.source,
    })),
  );

  return stringify(rows, {
    header: true,
    columns: [
      "workoutId",
      "workoutTitle",
      "workoutDate",
      "workoutCompleted",
      "workoutCompletedAt",
      "workoutNotes",
      "workoutExerciseCount",
      "workoutCommentCount",
      "workoutCommentsText",
      "workoutSource",
      "exerciseName",
      "exerciseInstruction",
      "exerciseOriginalCoachDescription",
      "exerciseOriginalResult",
      "exerciseResultSummary",
      "exerciseSets",
      "exerciseReps",
      "exerciseRounds",
      "exerciseWeight",
      "exerciseDuration",
      "exerciseDistance",
      "exerciseSource",
    ],
  });
}

function parseLimit(value) {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function flattenComments(comments) {
  if (!Array.isArray(comments) || comments.length === 0) {
    return "";
  }

  return comments
    .map((comment) => {
      const prefix = [comment.commenterType, comment.createdAt].filter(Boolean).join(" @ ");
      return prefix ? `${prefix}: ${comment.body}` : comment.body;
    })
    .join("\n\n");
}

function flattenExerciseDetails(exercises) {
  if (!Array.isArray(exercises) || exercises.length === 0) {
    return "";
  }

  return exercises
    .map((exercise) => {
      const header = exercise.name || "Exercise";
      const instruction = exercise.instruction || exercise.originalCoachDescription || "";
      const result = exercise.originalResult || "";

      return [
        header,
        instruction,
        result ? `Result: ${result}` : "",
      ].filter(Boolean).join("\n");
    })
    .join("\n\n");
}

function createProgressState() {
  return {
    startedAt: Date.now(),
    lastMessage: "Starting...",
    phase: "init",
    routesVisited: 0,
    routesTotal: 0,
    workoutsFound: 0,
    workoutsExported: 0,
    responsesCaptured: 0,
    screenshotsDone: 0,
    screenshotsTotal: 0,
    rendered: false,
  };
}

function updateProgressState(state, message, progress) {
  state.lastMessage = message || state.lastMessage;
  if (progress && typeof progress === "object") {
    Object.assign(state, progress);
  }
}

function renderProgress(state) {
  const isInteractive = Boolean(process.stdout.isTTY);
  const { current, total, label } = selectProgressSegment(state);
  const ratio = total > 0 ? Math.max(0, Math.min(1, current / total)) : 0;
  const bar = buildBar(ratio, 24);
  const eta = estimateEta(state.startedAt, ratio);
  const detail =
    `routes ${state.routesVisited}/${state.routesTotal || "?"} | ` +
    `workouts ${state.workoutsExported || state.workoutsFound}/${state.workoutsFound || "?"} | ` +
    `shots ${state.screenshotsDone}/${state.screenshotsTotal || 0} | ` +
    `responses ${state.responsesCaptured}`;
  const line = `${label} ${bar} ${Math.round(ratio * 100).toString().padStart(3, " ")}%  ${detail}  ETA ${eta}  ${state.lastMessage}`;

  if (isInteractive) {
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    process.stdout.write(line.slice(0, process.stdout.columns ? Math.max(20, process.stdout.columns - 1) : line.length));
    state.rendered = true;
  } else {
    console.log(line);
  }
}

function finishProgress(state) {
  if (process.stdout.isTTY && state.rendered) {
    process.stdout.write("\n");
  }
}

function selectProgressSegment(state) {
  if (state.phase === "screenshots" && state.screenshotsTotal > 0) {
    return {
      label: "[screens]",
      current: state.screenshotsDone,
      total: state.screenshotsTotal,
    };
  }

  if (state.routesTotal > 0) {
    return {
      label: "[routes ]",
      current: state.routesVisited,
      total: state.routesTotal,
    };
  }

  return {
    label: "[start  ]",
    current: 0,
    total: 1,
  };
}

function buildBar(ratio, width) {
  const filled = Math.round(ratio * width);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}]`;
}

function estimateEta(startedAt, ratio) {
  if (ratio <= 0 || ratio >= 1) {
    return ratio >= 1 ? "00:00" : "--:--";
  }

  const elapsedMs = Date.now() - startedAt;
  const remainingMs = (elapsedMs / ratio) - elapsedMs;
  const totalSeconds = Math.max(0, Math.round(remainingMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
