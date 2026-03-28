const express = require("express");
const fs = require("fs");
const path = require("path");
const { stringify } = require("csv-stringify/sync");
const { extractTrueCoachData } = require("./truecoachExtractor");
const { createSessionStore } = require("./sessionStore");

function createApp({ dataDir, credentialStore = null }) {
  const app = express();
  const sessionStore = createSessionStore(dataDir);
  const jobs = new Map();

  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(path.join(process.cwd(), "public")));
  app.use("/exports", express.static(sessionStore.exportsDir));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/sessions", (_req, res) => {
    res.json({ sessions: sessionStore.listSessions() });
  });

  app.get("/api/prefill", (_req, res) => {
    const sessions = sessionStore.listSessions();
    const latestSession = sessions.find((session) => session.hasSavedCredentials);

    if (!latestSession) {
      return res.json({ session: null });
    }

    const credentials = credentialStore?.loadCredentials(latestSession.id) || null;
    if (!credentials) {
      return res.json({ session: null });
    }

    res.json({
      session: {
        id: latestSession.id,
        name: latestSession.name,
        email: credentials.email || latestSession.email,
        password: credentials.password || "",
        notes: latestSession.notes || "",
      },
    });
  });

  app.get("/api/jobs/:jobId", (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: "Job not found." });
    }

    res.json(job);
  });

  app.post("/api/jobs/:jobId/cancel", (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: "Job not found." });
    }

    if (job.status !== "running") {
      return res.json({ ok: true, status: job.status });
    }

    job.cancelRequested = true;
    job.logs.push({
      at: new Date().toISOString(),
      message: "Stop requested by user. Finalizing current state.",
    });
    res.json({ ok: true, status: "cancelling" });
  });

  app.post("/api/sessions", (req, res) => {
    const {
      name,
      email,
      password,
      notes = "",
      headless = false,
      keepBrowserOpen = false,
      maxPages = 20,
      workoutLimit = null,
    } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({
        error: "Session name, email, and password are required.",
      });
    }

    const id = sessionStore.createSessionId();
    const sessionPaths = sessionStore.ensureSessionPaths(id);
    const jobId = startJob(jobs, async (log, shouldStop) =>
      extractAndPersist({
        sessionStore,
        credentialStore,
        sessionId: id,
        sessionName: name,
        sessionEmail: email,
        sessionNotes: notes,
        extractionOptions: {
          email,
          password,
          headless: Boolean(headless),
          keepBrowserOpen: Boolean(keepBrowserOpen),
          maxPages: Number(maxPages) || 20,
          workoutLimit: parseWorkoutLimit(workoutLimit),
          storageStatePath: sessionPaths.storageStatePath,
          persistStorageState: true,
          onProgress: log,
          shouldStop,
        },
      }),
    );

    res.status(202).json({ ok: true, jobId });
  });

  app.post("/api/sessions/:sessionId/export", (req, res) => {
    const session = sessionStore.getSession(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found." });
    }

    const {
      headless = true,
      keepBrowserOpen = false,
      maxPages = 20,
      workoutLimit = null,
    } = req.body || {};
    const { storageStatePath } = sessionStore.ensureSessionPaths(session.id);
    const storedCredentials = credentialStore?.loadCredentials(session.id) || null;
    const hasStorageState = fs.existsSync(storageStatePath);

    if (!hasStorageState && !storedCredentials?.password) {
      return res.status(400).json({
        error: "No saved browser session or encrypted credentials were found. Recreate the session once.",
      });
    }

    const jobId = startJob(jobs, async (log, shouldStop) =>
      extractAndPersist({
        sessionStore,
        credentialStore,
        sessionId: session.id,
        sessionName: session.name,
        sessionEmail: session.email,
        sessionNotes: session.notes,
        extractionOptions: {
          email: storedCredentials?.email || session.email,
          password: storedCredentials?.password || null,
          headless: Boolean(headless),
          keepBrowserOpen: Boolean(keepBrowserOpen),
          maxPages: Number(maxPages) || 20,
          workoutLimit: parseWorkoutLimit(workoutLimit),
          storageStatePath,
          useStoredSession: hasStorageState,
          persistStorageState: true,
          onProgress: log,
          shouldStop,
        },
      }),
    );

    res.status(202).json({ ok: true, jobId });
  });

  app.delete("/api/sessions/:sessionId", (req, res) => {
    const deleted = sessionStore.deleteSession(req.params.sessionId);
    if (!deleted) {
      return res.status(404).json({ error: "Session not found." });
    }

    credentialStore?.deleteCredentials(req.params.sessionId);
    res.json({ ok: true });
  });

  return app;
}

function startJob(jobs, runner) {
  const jobId = Math.random().toString(36).slice(2, 10);
  const job = {
    id: jobId,
    status: "running",
    cancelRequested: false,
    logs: [],
    progress: {
      routesVisited: 0,
      routesTotal: 0,
      workoutsFound: 0,
      workoutsExported: 0,
      responsesCaptured: 0,
    },
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);

  const log = (message, progress = null) => {
    job.logs.push({
      at: new Date().toISOString(),
      message,
    });
    if (progress && typeof progress === "object") {
      job.progress = {
        ...job.progress,
        ...progress,
      };
    }
  };

  Promise.resolve()
    .then(() => runner(log, () => job.cancelRequested))
    .then((result) => {
      job.status = "completed";
      job.result = result;
       job.progress = {
        ...job.progress,
        workoutsFound: result.summary?.totalWorkoutCount ?? job.progress.workoutsFound,
        workoutsExported: result.summary?.workoutCount ?? job.progress.workoutsExported,
      };
      log("Job completed.");
    })
    .catch((error) => {
      job.status = "failed";
      job.error = error.message || "Job failed.";
      log(job.error);
    });

  return jobId;
}

function parseWorkoutLimit(value) {
  if (value === "" || value === null || value === undefined) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

async function extractAndPersist({
  sessionStore,
  credentialStore,
  sessionId,
  sessionName,
  sessionEmail,
  sessionNotes,
  extractionOptions,
}) {
  const exportBundle = createExportBundle(sessionStore.exportsDir, sessionId);
  const hasSavedCredentials = Boolean(
    credentialStore && extractionOptions.email && extractionOptions.password,
  );

  if (credentialStore && extractionOptions.email && extractionOptions.password) {
    credentialStore.saveCredentials(sessionId, {
      email: extractionOptions.email,
      password: extractionOptions.password,
    });
  }

  const result = await extractTrueCoachData({
    ...extractionOptions,
    artifactDir: exportBundle.dir,
    captureScreenshots: true,
  });
  const session = sessionStore.upsertSession({
    id: sessionId,
    name: sessionName,
    email: sessionEmail,
    notes: sessionNotes,
    hasSavedCredentials,
  });
  const files = writeExportFiles(exportBundle, result);
  const updatedSession = sessionStore.updateSessionExport(session.id, result.summary);

  return {
    ok: true,
    session: updatedSession || session,
    summary: result.summary,
    warnings: result.warnings,
    files,
    workouts: result.workouts,
  };
}

function writeExportFiles(exportBundle, result) {
  const jsonName = "truecoach-export.json";
  const csvName = "truecoach-workouts.csv";
  const exerciseCsvName = "truecoach-exercise-results.csv";
  const reviewCsvName = "truecoach-llm-review.csv";

  const jsonPath = path.join(exportBundle.dir, jsonName);
  const csvPath = path.join(exportBundle.dir, csvName);
  const exerciseCsvPath = path.join(exportBundle.dir, exerciseCsvName);
  const reviewCsvPath = path.join(exportBundle.dir, reviewCsvName);

  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2), "utf8");

  fs.writeFileSync(
    csvPath,
    stringify(
      result.workouts.map((workout) => ({
        ...workout,
        commentsText: flattenComments(workout.comments),
        exerciseDetailsText: flattenExerciseDetails(workout.exercises),
      })),
      {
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
      },
    ),
    "utf8",
  );

  const exerciseRows = result.workouts.flatMap((workout) =>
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

  const exerciseCsv = stringify(exerciseRows, {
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
  fs.writeFileSync(exerciseCsvPath, exerciseCsv, "utf8");

  const reviewRows = result.workouts.flatMap((workout) => {
    const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];

    if (exercises.length === 0) {
      return [
        {
          workoutId: workout.id,
          workoutTitle: workout.title,
          workoutDate: workout.date,
          workoutCompleted: workout.completed,
          workoutCompletedAt: workout.completedAt,
          workoutNotes: workout.notes,
          workoutExerciseCount: workout.exerciseCount,
          workoutSource: workout.source,
          exerciseName: "",
          exerciseInstruction: "",
          exerciseOriginalCoachDescription: "",
          exerciseOriginalResult: "",
          exerciseResultSummary: "",
          exerciseSets: "",
          exerciseReps: "",
          exerciseRounds: "",
          exerciseWeight: "",
          exerciseDuration: "",
          exerciseDistance: "",
          exerciseSource: "",
        },
      ];
    }

    return exercises.map((exercise) => ({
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
    }));
  });

  const reviewCsv = stringify(reviewRows, {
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
  fs.writeFileSync(reviewCsvPath, reviewCsv, "utf8");

  return {
    folder: exportBundle.url,
    json: `${exportBundle.url}/${jsonName}`,
    workoutsCsv: `${exportBundle.url}/${csvName}`,
    exerciseResultsCsv: `${exportBundle.url}/${exerciseCsvName}`,
    llmReviewCsv: `${exportBundle.url}/${reviewCsvName}`,
    screenshots: `${exportBundle.url}/screenshots`,
  };
}

function createExportBundle(exportsDir, sessionId) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folderName = `${sessionId}-${timestamp}`;
  const dir = path.join(exportsDir, folderName);
  fs.mkdirSync(dir, { recursive: true });
  return {
    dir,
    url: `/exports/${folderName}`,
  };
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

module.exports = {
  createApp,
};
