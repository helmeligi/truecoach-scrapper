const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const LOGIN_URL = "https://app.truecoach.co/";
const JSON_URL_HINTS = [
  "workout",
  "calendar",
  "session",
  "program",
  "result",
  "exercise",
  "client",
  "assignment",
  "history",
  "past",
];

async function extractTrueCoachData({
  email,
  password,
  headless,
  keepBrowserOpen,
  maxPages,
  workoutLimit,
  storageStatePath,
  useStoredSession,
  persistStorageState,
  onProgress,
  shouldStop,
  artifactDir,
  captureScreenshots = false,
}) {
  const reportProgress = (message, progress = null) => {
    if (typeof onProgress === "function") {
      onProgress(message, progress);
    }
  };
  const isStopped = () => typeof shouldStop === "function" && shouldStop();

  reportProgress(`Launching browser in ${headless ? "headless" : "visible"} mode.`);
  if (useStoredSession && storageStatePath) {
    reportProgress("Attempting export with saved browser session.");
  } else if (email && password) {
    reportProgress("No reusable browser session found. Will use encrypted saved credentials if login is required.");
  }
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext(
    storageStatePath && useStoredSession ? { storageState: storageStatePath } : {},
  );
  const page = await context.newPage();
  const responseBucket = [];
  const warnings = [];

  page.on("response", async (response) => {
    const url = response.url();
    const contentType = response.headers()["content-type"] || "";
    const isJson = contentType.includes("application/json");
    const loweredUrl = url.toLowerCase();
    const looksRelevant =
      loweredUrl.includes("/proxy/api/") &&
      JSON_URL_HINTS.some((hint) => loweredUrl.includes(hint));

    if (!isJson || !looksRelevant) {
      return;
    }

    try {
      const body = await response.json();
      responseBucket.push({
        url,
        status: response.status(),
        body,
      });
      if (responseBucket.length <= 10 || responseBucket.length % 10 === 0) {
        reportProgress(`Captured ${responseBucket.length} relevant API responses.`, {
          phase: "capture",
          responsesCaptured: responseBucket.length,
        });
      }
    } catch (_error) {
      warnings.push(`Skipped non-parseable JSON response from ${url}`);
    }
  });

  try {
    reportProgress(`Opening ${LOGIN_URL}`);
    await gotoWithRetry(page, LOGIN_URL, reportProgress);
    const needsLogin = await isLoginPage(page);

    if (needsLogin) {
      if (!email || !password) {
        throw new Error(
          "Stored session is no longer valid and no credentials were provided for reauthentication.",
        );
      }

      reportProgress("Login page detected. Filling saved credentials automatically.");
      await login(page, email, password);
      reportProgress("Credentials submitted. Waiting for post-login state.");
      await waitForPostLogin(page);
      await settleClientOrigin(page, reportProgress);
      reportProgress("Login completed.");
    } else {
      await settleClientOrigin(page, reportProgress);
      reportProgress("Existing saved session is still valid.");
    }

    reportProgress(`Current page after auth: ${page.url()}`);

    if (persistStorageState && storageStatePath) {
      await context.storageState({ path: storageStatePath });
      reportProgress("Saved authenticated browser state locally.");
    }

    reportProgress(`Probing up to ${maxPages} routes for workout data.`);
    await crawlLikelyWorkoutViews(page, maxPages, reportProgress, isStopped);
    if (isStopped()) {
      reportProgress("Stop requested. Finalizing partial export from captured data.");
    }
    reportProgress("Route probing finished. Normalizing captured responses.");

    const rawPayloads = responseBucket.map((item) => item.body);
    const workouts = dedupeWorkouts(
      rawPayloads.flatMap((payload) => extractWorkoutRecords(payload)),
    ).filter((workout) => (workout.exerciseCount ?? workout.exercises?.length ?? 0) > 0);
    const limitedWorkouts = Number.isInteger(workoutLimit) && workoutLimit > 0
      ? workouts.slice(0, workoutLimit)
      : workouts;

    reportProgress("Workout normalization finished.", {
      phase: "normalize",
      workoutsFound: workouts.length,
      workoutsExported: limitedWorkouts.length,
    });

    if (limitedWorkouts.length === 0) {
      warnings.push(
        "No structured workouts were detected from captured network responses. The raw responses may still contain usable data.",
      );
    }

    if (captureScreenshots && artifactDir && limitedWorkouts.length > 0) {
      reportProgress("Capturing workout screenshots.");
      const screenshots = await captureWorkoutScreenshots(
        page,
        limitedWorkouts,
        artifactDir,
        reportProgress,
        isStopped,
      );
      limitedWorkouts.forEach((workout) => {
        workout.screenshot = screenshots.get(workout.id) || "";
      });
    }

    reportProgress(
      `Extraction complete. Found ${workouts.length} workouts${limitedWorkouts.length !== workouts.length ? `, exporting ${limitedWorkouts.length}` : ""}.`,
    );

    return {
      summary: {
        workoutCount: limitedWorkouts.length,
        totalWorkoutCount: workouts.length,
        responseCount: responseBucket.length,
        cancelled: isStopped(),
        appliedWorkoutLimit:
          Number.isInteger(workoutLimit) && workoutLimit > 0 ? workoutLimit : null,
      },
      workouts: limitedWorkouts,
      warnings,
      capturedResponses: responseBucket.map((item) => ({
        url: item.url,
        status: item.status,
      })),
      raw: rawPayloads,
    };
  } finally {
    if (!keepBrowserOpen) {
      reportProgress("Closing browser.");
      await context.close();
      await browser.close();
    }
  }
}

async function login(page, email, password) {
  const emailSelector = [
    "input[type='email']",
    "input[name*='email' i]",
    "input[placeholder*='email' i]",
  ].join(", ");
  const passwordSelector = [
    "input[type='password']",
    "input[name*='password' i]",
    "input[placeholder*='password' i]",
  ].join(", ");

  await page.waitForSelector(emailSelector, { timeout: 20000 });
  await page.fill(emailSelector, email);
  await page.fill(passwordSelector, password);

  const submitLocators = [
    page.locator("button[type='submit']").first(),
    page.getByRole("button", { name: /sign in/i }).first(),
    page.getByRole("button", { name: /log in/i }).first(),
    page.getByText(/sign in/i).first(),
    page.getByText(/log in/i).first(),
  ];

  for (const locator of submitLocators) {
    try {
      await locator.click({ timeout: 2000 });
      return;
    } catch (_error) {
      // Try the next submit target.
    }
  }

  throw new Error("Could not find a working sign-in button on the login page.");
}

async function waitForPostLogin(page) {
  try {
    await page.waitForFunction(() => {
      const url = window.location.href.toLowerCase();
      const passwordInput = document.querySelector("input[type='password']");
      const looksLoggedOut = url.includes("/login") || url.includes("/sign");
      return !looksLoggedOut && !passwordInput;
    }, { timeout: 30000 });
  } catch (_error) {
    // Fall through to final URL check.
  }

  const url = page.url().toLowerCase();
  const stillOnLoginPage = url.includes("sign") || url.includes("login");
  const hasPasswordField = await page
    .locator("input[type='password']")
    .first()
    .isVisible({ timeout: 1000 })
    .catch(() => false);

  if (stillOnLoginPage || hasPasswordField) {
    throw new Error(
      "Login appears to have failed or requires an extra step such as MFA or CAPTCHA. Run again with the browser visible.",
    );
  }
}

async function isLoginPage(page) {
  try {
    await page.waitForTimeout(15000);
    return await page.locator("input[type='password']").first().isVisible({ timeout: 2000 });
  } catch (_error) {
    const url = page.url().toLowerCase();
    return url.includes("sign") || url.includes("login");
  }
}

async function settleClientOrigin(page, reportProgress = null) {
  const currentHost = new URL(page.url()).hostname;
  if (currentHost !== "app.truecoach.co") {
    return;
  }

  try {
    if (typeof reportProgress === "function") {
      reportProgress("Waiting for final client-site redirect.");
    }

    await page.waitForFunction(() => window.location.hostname !== "app.truecoach.co", {
      timeout: 12000,
    });
  } catch (_error) {
    // Some accounts may stay on the app domain.
  }
}

async function crawlLikelyWorkoutViews(page, maxPages, reportProgress = null, shouldStop = null) {
  const baseOrigin = getBaseOrigin(page.url());
  const candidatePaths = [
    "/client",
    "/client/workouts",
    "/client/workouts?_=true",
    "/client/workouts?view=past&_=true",
    "/client/workouts?tab=past&_=true",
    "/client/past",
    "/client/history",
    "/client/profile",
    "/workouts",
    "/",
  ];

  const plannedPaths = candidatePaths.slice(0, maxPages);

  for (const [index, candidatePath] of plannedPaths.entries()) {
    if (typeof reportProgress === "function") {
      reportProgress(`Route ${index + 1} of ${plannedPaths.length}`, {
        phase: "routes",
        routesVisited: index,
        routesTotal: plannedPaths.length,
      });
    }

    if (page.isClosed()) {
      return;
    }

    if (typeof shouldStop === "function" && shouldStop()) {
      return;
    }

    try {
      const targetUrl = `${baseOrigin}${candidatePath}`;
      if (typeof reportProgress === "function") {
        reportProgress(`Probing ${targetUrl}`);
      }
      await gotoWithRetry(page, targetUrl);
      await page.waitForTimeout(2000);

      if (targetUrl.includes("/client/workouts")) {
        await captureWorkoutTabs(page, reportProgress, shouldStop);
      } else if (targetUrl.includes("/client/past")) {
        await captureSingleWorkoutTab(page, "Past", /^past$/i, reportProgress);
      }

      await autoScroll(page);
      if (typeof shouldStop === "function" && shouldStop()) {
        return;
      }
      if (typeof reportProgress === "function") {
        reportProgress(`Visited ${targetUrl}`, {
          phase: "routes",
          routesVisited: index + 1,
          routesTotal: plannedPaths.length,
        });
      }
    } catch (_error) {
      // Ignore navigation misses and keep exploring.
    }
  }
}

async function captureWorkoutTabs(page, reportProgress = null, shouldStop = null) {
  if (typeof shouldStop === "function" && shouldStop()) {
    return;
  }

  await captureSingleWorkoutTab(page, "Upcoming", /upcoming/i, reportProgress, true);

  if (typeof shouldStop === "function" && shouldStop()) {
    return;
  }

  await captureSingleWorkoutTab(page, "Past", /^past$/i, reportProgress);
}

async function captureSingleWorkoutTab(
  page,
  name,
  pattern,
  reportProgress = null,
  allowDefault = false,
) {
  try {
    if (typeof reportProgress === "function") {
      reportProgress(`Opening ${name} tab on workouts page.`);
    }

    const locatorCandidates = [
      page.getByRole("tab", { name: pattern }).first(),
      page.getByRole("button", { name: pattern }).first(),
      page.getByText(pattern).first(),
    ];

    let clicked = false;
    for (const locator of locatorCandidates) {
      try {
        await locator.click({ timeout: 1500 });
        clicked = true;
        break;
      } catch (_error) {
        // Try next locator.
      }
    }

    if (!clicked && allowDefault) {
      clicked = true;
    }

    if (clicked) {
      await page.waitForTimeout(2500);
      await autoScroll(page);
    }
  } catch (_error) {
    // Ignore tab interaction misses and continue.
  }
}

function getBaseOrigin(currentUrl) {
  try {
    return new URL(currentUrl).origin;
  } catch (_error) {
    return "https://app.truecoach.co";
  }
}

async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let total = 0;
      const step = 600;
      const timer = setInterval(() => {
        window.scrollBy(0, step);
        total += step;
        if (total > 4800) {
          clearInterval(timer);
          resolve();
        }
      }, 150);
    });
  });
}

async function gotoWithRetry(page, url, reportProgress = null, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, {
        waitUntil: "commit",
        timeout: 30000,
      });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts && typeof reportProgress === "function") {
        reportProgress(`Navigation retry ${attempt} for ${url}`);
      }
    }
  }

  throw lastError;
}

function findWorkoutCandidates(value, trail = []) {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findWorkoutCandidates(item, trail.concat(index)));
  }

  if (!value || typeof value !== "object") {
    return [];
  }

  const matches = [];
  if (looksLikeWorkout(value)) {
    matches.push(normalizeWorkout(value, trail.join(".")));
  }

  return matches.concat(
    Object.entries(value).flatMap(([key, child]) =>
      findWorkoutCandidates(child, trail.concat(key)),
    ),
  );
}

function extractWorkoutRecords(payload) {
  if (payload && typeof payload === "object") {
    if (Array.isArray(payload.workouts)) {
      const groupedItems = Array.isArray(payload.workout_items)
        ? groupWorkoutItems(payload.workout_items)
        : new Map();
      const groupedComments = Array.isArray(payload.comments)
        ? groupWorkoutComments(payload.comments)
        : new Map();

      return payload.workouts.map((workout) =>
        normalizeClientWorkout(
          workout,
          groupedItems.get(workout.id) || [],
          groupedComments.get(workout.id) || [],
          "client_payload",
        ),
      );
    }
  }

  return findWorkoutCandidates(payload);
}

function looksLikeWorkout(record) {
  const text = JSON.stringify(record).toLowerCase();
  const hasDate =
    typeof record.date === "string" ||
    typeof record.scheduledAt === "string" ||
    typeof record.completedAt === "string";
  const hasName =
    typeof record.title === "string" ||
    typeof record.name === "string" ||
    typeof record.workoutName === "string";
  const hasWorkoutWord = text.includes("workout") || text.includes("exercise");

  return hasDate && hasName && hasWorkoutWord;
}

function normalizeWorkout(record, source) {
  const exercises = extractExercises(record);
  return {
    id: pickFirst(record.id, record.workoutId, record.uuid, source),
    title: pickFirst(record.title, record.name, record.workoutName, "Untitled workout"),
    date: pickFirst(record.date, record.scheduledAt, record.startDate, ""),
    completed:
      typeof record.completed === "boolean"
        ? record.completed
        : typeof record.isCompleted === "boolean"
          ? record.isCompleted
          : record.status === "completed" || Boolean(record.completedAt),
    completedAt: pickFirst(record.completedAt, record.updatedAt, ""),
    notes: pickFirst(record.notes, record.comment, record.description, ""),
    exerciseCount: exercises.length,
    source,
    exercises,
  };
}

function normalizeClientWorkout(workout, workoutItems, workoutComments, source) {
  const exercises = workoutItems.map((item, index) => ({
    name: pickFirst(item.name, `Exercise ${index + 1}`),
    resultSummary: summarizeExerciseResult(item),
    sets: extractMetric(item.info, /^\s*(\d+)\s*x/im),
    reps: extractMetric(item.info, /x\s*([0-9]+(?:-[0-9]+)?(?:\/[a-z0-9]+)?)\s*(?:x|$)/im),
    weight: extractMetric(item.info, /x\s*([0-9]+(?:\.[0-9]+)?\s*(?:kg|lb|lbs|kgs|kg\/arm))/im),
    duration: extractMetric(item.info, /([0-9]+\s*(?:sec|secs|min|mins|minutes))/im),
    distance: extractMetric(item.info, /([0-9]+(?:\.[0-9]+)?\s*(?:m|km|mi))/im),
    source: pickFirst(item.id, item.exercise_id, "client_item"),
  }));
  const comments = workoutComments.map((comment) => ({
    id: pickFirst(comment.id, ""),
    body: pickFirst(comment.body, ""),
    createdAt: pickFirst(comment.created_at, ""),
    commenterType: pickFirst(comment.commenter?.type, ""),
    commenterId: pickFirst(comment.commenter?.id, ""),
  }));

  return {
    id: pickFirst(workout.id, workout.uuid, source),
    title: pickFirst(workout.title, extractTextFromHtml(workout.short_description), "Untitled workout"),
    date: pickFirst(workout.due, workout.created_at, ""),
    completed: workout.state === "complete" || workout.state === "completed",
    completedAt: pickFirst(workout.completed_at, workout.updated_at, ""),
    notes: extractTextFromHtml(
      pickFirst(workout.short_description, workout.rest_day_instructions, ""),
    ),
    exerciseCount: exercises.length,
    commentCount: comments.length,
    comments,
    source,
    exercises,
  };
}

function extractExercises(record) {
  const collections = [
    record.exercises,
    record.movements,
    record.items,
    record.blocks,
    record.results,
  ].filter(Array.isArray);

  return collections.flatMap((collection) =>
    collection
      .filter((item) => item && typeof item === "object")
      .map((item, index) => ({
        name: pickFirst(item.name, item.title, item.exerciseName, `Exercise ${index + 1}`),
        resultSummary: summarizeExerciseResult(item),
        sets: pickFirst(item.sets, item.setCount, ""),
        reps: pickFirst(item.reps, item.repCount, ""),
        weight: pickFirst(item.weight, item.load, ""),
        duration: pickFirst(item.duration, item.time, ""),
        distance: pickFirst(item.distance, ""),
        source: pickFirst(item.id, item.uuid, "embedded"),
      })),
  );
}

function summarizeExerciseResult(item) {
  const parts = [
    item.result,
    item.score,
    item.notes,
    item.comment,
    item.status,
  ].filter(Boolean);
  return parts.join(" | ");
}

function groupWorkoutItems(items) {
  const grouped = new Map();
  for (const item of items) {
    const workoutId = item?.workout_id;
    if (!workoutId) {
      continue;
    }

    if (!grouped.has(workoutId)) {
      grouped.set(workoutId, []);
    }

    grouped.get(workoutId).push(item);
  }

  return grouped;
}

function groupWorkoutComments(comments) {
  const grouped = new Map();
  for (const comment of comments) {
    const workoutId = comment?.workout_id;
    if (!workoutId) {
      continue;
    }

    if (!grouped.has(workoutId)) {
      grouped.set(workoutId, []);
    }

    grouped.get(workoutId).push(comment);
  }

  return grouped;
}

function extractTextFromHtml(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMetric(text, regex) {
  if (!text) {
    return "";
  }

  const match = String(text).match(regex);
  return match?.[1] || "";
}

function dedupeWorkouts(workouts) {
  const seen = new Set();
  return workouts.filter((workout) => {
    const key = `${workout.id}|${workout.title}|${workout.date}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function pickFirst(...values) {
  return values.find((value) => value !== undefined && value !== null) ?? "";
}

async function captureWorkoutScreenshots(page, workouts, artifactDir, reportProgress, shouldStop) {
  const screenshotDir = path.join(artifactDir, "screenshots");
  await ensureDir(screenshotDir);
  const screenshots = new Map();
  const usedNames = new Set();
  const renderPage = await page.context().newPage();

  for (const workout of workouts) {
    if (typeof shouldStop === "function" && shouldStop()) {
      break;
    }

    if (typeof reportProgress === "function") {
      reportProgress(`Rendering screenshot ${screenshots.size + 1} of ${workouts.length}.`, {
        phase: "screenshots",
        screenshotsDone: screenshots.size,
        screenshotsTotal: workouts.length,
      });
    }

    const savedPath = await renderWorkoutScreenshot(renderPage, workout, screenshotDir, usedNames);
    if (savedPath) {
      screenshots.set(workout.id, savedPath);
      if (typeof reportProgress === "function") {
        reportProgress(`Saved screenshot for ${workout.title}.`, {
          phase: "screenshots",
          screenshotsDone: screenshots.size,
          screenshotsTotal: workouts.length,
        });
      }
    }
  }

  await renderPage.close();
  return screenshots;
}

async function renderWorkoutScreenshot(page, workout, screenshotDir, usedNames) {
  const fileName = buildScreenshotFileName(workout, usedNames);
  const fullPath = path.join(screenshotDir, fileName);
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.setContent(buildWorkoutScreenshotHtml(workout), {
    waitUntil: "domcontentloaded",
  });
  const target = page.locator(".sheet").first();
  await target.screenshot({ path: fullPath });
  return fullPath;
}

function buildScreenshotFileName(workout, usedNames) {
  const rawDate = String(workout.date || "");
  const normalizedDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate)
    ? rawDate.slice(0, 10).replace(/-/g, "_")
    : "Unknown_Date";
  const normalizedTitle = String(workout.title || "Workout")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 80);
  let base = `${normalizedDate}_${normalizedTitle || "Workout"}`;
  let candidate = `${base}.png`;
  let index = 2;

  while (usedNames.has(candidate)) {
    candidate = `${base}_${index}.png`;
    index += 1;
  }

  usedNames.add(candidate);
  return candidate;
}

function buildWorkoutScreenshotHtml(workout) {
  const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];
  const comments = Array.isArray(workout.comments) ? workout.comments : [];
  const state = workout.completed ? "Completed" : "Upcoming";
  const notes = escapeHtml(workout.notes || "No notes");
  const date = escapeHtml(formatDisplayDate(workout.date));
  const exerciseMarkup = exercises.length
    ? exercises.map((exercise, index) => `
        <section class="exercise">
          <div class="exercise-head">
            <span class="badge">${index + 1}</span>
            <h3>${escapeHtml(exercise.name || "Exercise")}</h3>
          </div>
          <p class="result">${escapeHtml(exercise.resultSummary || "No recorded result")}</p>
          <div class="metrics">
            ${renderMetricChip("Sets", exercise.sets)}
            ${renderMetricChip("Reps", exercise.reps)}
            ${renderMetricChip("Weight", exercise.weight)}
            ${renderMetricChip("Duration", exercise.duration)}
            ${renderMetricChip("Distance", exercise.distance)}
          </div>
        </section>
      `).join("")
    : `<p class="empty">No exercises extracted.</p>`;
  const commentsMarkup = comments.length
    ? comments.map((comment) => `
        <article class="comment">
          <p class="comment-meta">${escapeHtml([comment.commenterType, formatDisplayDate(comment.createdAt, true)].filter(Boolean).join(" • "))}</p>
          <p class="comment-body">${escapeHtml(comment.body || "")}</p>
        </article>
      `).join("")
    : `<p class="empty">No comments extracted.</p>`;

  return `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        body { margin: 0; font-family: Georgia, 'Times New Roman', serif; background: #edf1f8; color: #152235; }
        .sheet { width: 1200px; margin: 0 auto; padding: 36px; background: linear-gradient(180deg, #fdfefe 0%, #f4f7fb 100%); }
        .hero { display: flex; justify-content: space-between; gap: 24px; align-items: start; padding: 28px; border-radius: 24px; background: #1f3a8a; color: white; }
        .hero h1 { margin: 8px 0 0; font-size: 42px; line-height: 1.02; }
        .hero p { margin: 0; }
        .stamp { min-width: 140px; padding: 18px; border-radius: 20px; background: rgba(255,255,255,0.12); text-align: right; }
        .stamp h2 { margin: 8px 0; font-size: 34px; }
        .pill { display: inline-block; padding: 8px 14px; border-radius: 999px; background: rgba(255,255,255,0.16); font-size: 14px; text-transform: uppercase; letter-spacing: .08em; }
        .grid { display: grid; grid-template-columns: 1.4fr .8fr; gap: 20px; margin-top: 22px; }
        .panel { padding: 22px; border-radius: 20px; background: white; box-shadow: 0 18px 40px rgba(31,58,138,0.08); }
        .panel h2 { margin: 0 0 14px; font-size: 22px; }
        .notes { white-space: pre-wrap; line-height: 1.45; color: #425466; }
        .exercise { padding: 16px 0; border-top: 1px solid #e3e8f1; }
        .exercise:first-child { border-top: 0; padding-top: 0; }
        .exercise-head { display: flex; gap: 12px; align-items: center; }
        .exercise-head h3 { margin: 0; font-size: 24px; }
        .badge { width: 32px; height: 32px; border-radius: 10px; background: #eef3ff; color: #1f3a8a; display: inline-grid; place-items: center; font-weight: 700; }
        .result { margin: 10px 0 0; color: #233246; white-space: pre-wrap; }
        .metrics { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
        .metric { padding: 8px 12px; border-radius: 999px; background: #eef2f8; font-size: 14px; }
        .comment { padding: 14px 0; border-top: 1px solid #e3e8f1; }
        .comment:first-child { border-top: 0; padding-top: 0; }
        .comment-meta { margin: 0; color: #627085; font-size: 13px; text-transform: capitalize; }
        .comment-body { margin: 8px 0 0; white-space: pre-wrap; line-height: 1.45; }
        .empty { margin: 0; color: #627085; }
      </style>
    </head>
    <body>
      <main class="sheet">
        <section class="hero">
          <div>
            <span class="pill">${escapeHtml(state)}</span>
            <p>${date}</p>
            <h1>${escapeHtml(workout.title || "Workout")}</h1>
          </div>
          <div class="stamp">
            <p>Exercises</p>
            <h2>${escapeHtml(String(workout.exerciseCount || exercises.length))}</h2>
            <p>Comments ${escapeHtml(String(workout.commentCount || comments.length))}</p>
          </div>
        </section>
        <section class="grid">
          <div class="panel">
            <h2>Exercises and Results</h2>
            ${exerciseMarkup}
          </div>
          <div class="panel">
            <h2>Notes</h2>
            <p class="notes">${notes}</p>
            <h2 style="margin-top:22px;">Comments</h2>
            ${commentsMarkup}
          </div>
        </section>
      </main>
    </body>
  </html>`;
}

function renderMetricChip(label, value) {
  if (!value) {
    return "";
  }
  return `<span class="metric">${escapeHtml(label)}: ${escapeHtml(String(value))}</span>`;
}

function formatDisplayDate(value, includeTime = false) {
  if (!value) {
    return "Unknown date";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("en-US", includeTime ? {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  } : {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function ensureDir(dir) {
  await fs.promises.mkdir(dir, { recursive: true });
}

module.exports = {
  extractTrueCoachData,
};
