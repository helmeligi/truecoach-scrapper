const form = document.getElementById("session-form");
const statusBox = document.getElementById("status");
const downloads = document.getElementById("downloads");
const sessionsBox = document.getElementById("sessions");
const refreshButton = document.getElementById("refresh");
const logsBox = document.getElementById("logs");
const workoutsBox = document.getElementById("workouts");
const workoutSummaryBox = document.getElementById("workout-summary");
const stopJobButton = document.getElementById("stop-job");
const progressFill = document.getElementById("progress-fill");
const progressText = document.getElementById("progress-text");
let activeJobId = null;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  downloads.innerHTML = "";
  logsBox.textContent = "Starting session creation...";
  statusBox.textContent = "Creating saved session and running initial export...";
  workoutsBox.innerHTML = "<p>Waiting for extraction results...</p>";
  workoutSummaryBox.innerHTML = "<p>No export summary yet.</p>";
  setActiveJob(null);
  renderProgress();

  const payload = {
    name: form.name.value,
    email: form.email.value,
    password: form.password.value,
    notes: form.notes.value,
    headless: form.headless.checked,
    maxPages: Number(form.maxPages.value || 20),
    workoutLimit: form.workoutLimit.value.trim(),
  };

  try {
    const response = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Extraction failed.");
    }

    setActiveJob(data.jobId);
    const job = await waitForJob(data.jobId);
    renderCompletedJob(job);
    form.reset();
    form.maxPages.value = 20;
    await loadSessions();
  } catch (error) {
    statusBox.textContent = error.message;
  }
});

refreshButton.addEventListener("click", () => {
  loadSessions();
});

sessionsBox.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) {
    return;
  }

  const sessionId = button.dataset.id;
  const action = button.dataset.action;

  if (action === "export") {
    const sessionCard = button.closest(".session");
    const limitInput = sessionCard?.querySelector(".session-limit");
    const workoutLimit = limitInput ? limitInput.value.trim() : "";
    statusBox.textContent = "Running one-click export...";
    logsBox.textContent = "Starting export...";
    downloads.innerHTML = "";
    workoutsBox.innerHTML = "<p>Waiting for extraction results...</p>";
    workoutSummaryBox.innerHTML = "<p>No export summary yet.</p>";
    setActiveJob(null);
    renderProgress();

    try {
      const response = await fetch(`/api/sessions/${sessionId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          headless: true,
          maxPages: 20,
          workoutLimit: workoutLimit === null ? "" : workoutLimit.trim(),
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Export failed.");
      }

      setActiveJob(data.jobId);
      const job = await waitForJob(data.jobId);
      renderCompletedJob(job);
      await loadSessions();
    } catch (error) {
      statusBox.textContent = error.message;
    }
  }

  if (action === "delete") {
    try {
      const response = await fetch(`/api/sessions/${sessionId}`, {
        method: "DELETE",
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Delete failed.");
      }

      downloads.innerHTML = "";
      statusBox.textContent = "Session deleted.";
      await loadSessions();
    } catch (error) {
      statusBox.textContent = error.message;
    }
  }
});

stopJobButton.addEventListener("click", async () => {
  if (!activeJobId) {
    return;
  }

  try {
    await fetch(`/api/jobs/${activeJobId}/cancel`, {
      method: "POST",
    });
    stopJobButton.disabled = true;
    progressText.textContent = "Stop requested. Finalizing current state...";
  } catch (error) {
    statusBox.textContent = error.message;
  }
});

async function waitForJob(jobId) {
  while (true) {
    const response = await fetch(`/api/jobs/${jobId}`);
    const job = await response.json();

    if (!response.ok) {
      throw new Error(job.error || "Job lookup failed.");
    }

    renderLogs(job.logs || []);
    renderProgress(job.progress, job.status, job.cancelRequested);

    if (job.status === "completed") {
      setActiveJob(null);
      return job;
    }

    if (job.status === "failed") {
      setActiveJob(null);
      throw new Error(job.error || "Extraction failed.");
    }

    await sleep(1000);
  }
}

function renderCompletedJob(job) {
  renderStatus(job.result);
  renderDownloads(job.result.files);
  renderWorkouts(job.result.workouts || [], job.result.summary || {});
  renderLogs(job.logs || []);
  renderProgress(job.progress, job.status, job.cancelRequested, job.result?.summary);
}

function renderStatus(data) {
  statusBox.textContent = JSON.stringify(
    {
      session: data.session?.name,
      summary: data.summary,
      warnings: data.warnings,
    },
    null,
    2,
  );
}

function renderDownloads(files) {
  downloads.innerHTML = `
    <a href="${files.folder}" target="_blank" rel="noreferrer">Open export folder</a>
    <a href="${files.screenshots}" target="_blank" rel="noreferrer">Open screenshots folder</a>
    <a href="${files.json}" target="_blank" rel="noreferrer">Download JSON</a>
    <a href="${files.workoutsCsv}" target="_blank" rel="noreferrer">Download workouts CSV</a>
    <a href="${files.exerciseResultsCsv}" target="_blank" rel="noreferrer">Download exercise results CSV</a>
    <a href="${files.llmReviewCsv}" target="_blank" rel="noreferrer">Download LLM review CSV</a>
  `;
}

function renderProgress(progress = null, status = "idle", cancelRequested = false, summary = null) {
  const routesVisited = progress?.routesVisited ?? 0;
  const routesTotal = progress?.routesTotal ?? 0;
  const workoutsFound = summary?.totalWorkoutCount ?? progress?.workoutsFound ?? 0;
  const workoutsExported = summary?.workoutCount ?? progress?.workoutsExported ?? 0;
  const total = routesTotal > 0 ? routesTotal : 1;
  const percent = Math.max(0, Math.min(100, Math.round((routesVisited / total) * 100)));

  progressFill.style.width = `${routesTotal > 0 ? percent : 0}%`;

  if (status === "completed") {
    progressText.textContent =
      `Done. Exported ${workoutsExported} workouts` +
      `${workoutsFound ? ` out of ${workoutsFound} found` : ""}.`;
    stopJobButton.disabled = true;
    return;
  }

  if (status === "failed") {
    progressText.textContent = "Export failed.";
    stopJobButton.disabled = true;
    return;
  }

  if (activeJobId) {
    progressText.textContent =
      `Routes: ${routesVisited}/${routesTotal || "?"} | ` +
      `Workouts found: ${workoutsFound} | ` +
      `Will export: ${workoutsExported || workoutsFound}` +
      `${cancelRequested ? " | Stopping..." : ""}`;
    stopJobButton.disabled = cancelRequested;
    return;
  }

  progressText.textContent = "No active export.";
  stopJobButton.disabled = true;
}

function renderLogs(logs) {
  if (!logs.length) {
    logsBox.textContent = "No logs yet.";
    return;
  }

  logsBox.textContent = logs
    .map((entry) => `[${new Date(entry.at).toLocaleTimeString()}] ${entry.message}`)
    .join("\n");
}

function renderWorkouts(workouts, summary) {
  if (!workouts.length) {
    workoutSummaryBox.innerHTML = "<p>No export summary yet.</p>";
    workoutsBox.innerHTML = "<p>No extracted workouts found.</p>";
    return;
  }

  const completed = workouts.filter((workout) => workout.completed);
  const upcoming = workouts.filter((workout) => !workout.completed);
  const totalExercises = workouts.reduce(
    (count, workout) => count + (workout.exerciseCount ?? workout.exercises?.length ?? 0),
    0,
  );

  workoutSummaryBox.innerHTML = `
    <div class="summary-pill">
      <strong>${workouts.length}</strong>
      <span>Exported workouts</span>
    </div>
    <div class="summary-pill">
      <strong>${summary.totalWorkoutCount ?? workouts.length}</strong>
      <span>Total found</span>
    </div>
    <div class="summary-pill">
      <strong>${completed.length}</strong>
      <span>Completed</span>
    </div>
    <div class="summary-pill">
      <strong>${upcoming.length}</strong>
      <span>Upcoming</span>
    </div>
    <div class="summary-pill">
      <strong>${totalExercises}</strong>
      <span>Exercises</span>
    </div>
  `;

  workoutsBox.innerHTML = `
    ${renderWorkoutSection("Upcoming workouts", upcoming)}
    ${renderWorkoutSection("Completed workouts", completed)}
  `;
}

function renderWorkoutSection(title, workouts) {
  if (!workouts.length) {
    return `
      <section class="workout-section">
        <div class="workout-section-head">
          <h3>${title}</h3>
          <span>0</span>
        </div>
      </section>
    `;
  }

  const sorted = [...workouts].sort((left, right) =>
    String(left.date || "").localeCompare(String(right.date || "")),
  );

  return `
    <section class="workout-section">
      <div class="workout-section-head">
        <h3>${title}</h3>
        <span>${sorted.length}</span>
      </div>
      <div class="workout-grid">
        ${sorted.map((workout) => renderWorkoutCard(workout)).join("")}
      </div>
    </section>
  `;
}

function renderWorkoutCard(workout) {
  const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];
  const notes = workout.notes ? escapeHtml(workout.notes) : "No notes";
  const comments = Array.isArray(workout.comments) ? workout.comments : [];

  return `
    <details class="workout">
      <summary class="workout-head">
        <div class="workout-head-main">
          <span class="workout-date">${escapeHtml(formatWorkoutDate(workout.date))}</span>
          <h4>${escapeHtml(workout.title || "Untitled workout")}</h4>
        </div>
        <div class="workout-meta">
          <span class="workout-state ${workout.completed ? "is-complete" : "is-pending"}">
            ${workout.completed ? "Completed" : "Upcoming"}
          </span>
          <span>${exercises.length} exercises</span>
        </div>
      </summary>
      <div class="workout-body">
        <div class="workout-notes">
          <strong>Notes</strong>
          <p>${notes}</p>
        </div>
        <div class="workout-comments">
          <strong>Comments (${comments.length})</strong>
          ${
            comments.length
              ? comments.map((comment) => renderCommentItem(comment)).join("")
              : "<p>No comments extracted.</p>"
          }
        </div>
        <div class="exercise-list">
          ${
            exercises.length
              ? exercises.map((exercise) => renderExerciseItem(exercise)).join("")
              : '<p class="empty-exercises">No exercise rows were extracted for this workout.</p>'
          }
        </div>
      </div>
    </details>
  `;
}

function renderCommentItem(comment) {
  const meta = [comment.commenterType, formatWorkoutDate(comment.createdAt)]
    .filter(Boolean)
    .join(" • ");

  return `
    <article class="comment-item">
      <p class="comment-meta">${escapeHtml(meta || "Comment")}</p>
      <p class="comment-body">${escapeHtml(comment.body || "")}</p>
    </article>
  `;
}

function renderExerciseItem(exercise) {
  const metrics = [
    renderMetric("Sets", exercise.sets),
    renderMetric("Reps", exercise.reps),
    renderMetric("Rounds", exercise.rounds),
    renderMetric("Weight", exercise.weight),
    renderMetric("Duration", exercise.duration),
    renderMetric("Distance", exercise.distance),
  ].filter(Boolean);
  const instruction = exercise.instruction ? escapeHtml(exercise.instruction) : "";

  return `
    <article class="exercise-item">
      <div class="exercise-top">
        <h5>${escapeHtml(exercise.name || "Exercise")}</h5>
        <span>${escapeHtml(exercise.resultSummary || "No result")}</span>
      </div>
      ${instruction ? `<p class="exercise-instruction">${instruction}</p>` : ""}
      <div class="exercise-metrics">
        ${metrics.length ? metrics.join("") : '<span class="metric">No parsed metrics</span>'}
      </div>
    </article>
  `;
}

function renderMetric(label, value) {
  if (!value) {
    return "";
  }

  return `<span class="metric"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</span>`;
}

function formatWorkoutDate(value) {
  if (!value) {
    return "Unknown date";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

async function loadSessions() {
  sessionsBox.innerHTML = "<p>Loading sessions...</p>";

  try {
    const response = await fetch("/api/sessions");
    const data = await response.json();
    const sessions = data.sessions || [];

    if (sessions.length === 0) {
      sessionsBox.innerHTML = "<p>No saved sessions yet.</p>";
      return;
    }

    sessionsBox.innerHTML = "";
    sessions.forEach((session) => {
      const article = document.createElement("article");
      article.className = "session";
      article.innerHTML = `
        <div>
          <h3>${escapeHtml(session.name)}</h3>
          <p>${escapeHtml(session.email)}</p>
          <p>${escapeHtml(session.notes || "No notes")}</p>
          <p>Encrypted credentials: ${session.hasSavedCredentials ? "Saved" : "Not saved"}</p>
          <p>Last export: ${session.lastExportAt ? new Date(session.lastExportAt).toLocaleString() : "Never"}</p>
          <p>Last count: ${session.lastSummary?.workoutCount ?? 0} workouts</p>
        </div>
        <div class="session-actions">
          <input type="number" min="1" placeholder="All workouts" class="session-limit" />
          <button type="button" data-action="export" data-id="${session.id}">One-click export</button>
          <button type="button" data-action="delete" data-id="${session.id}" class="secondary">Delete</button>
        </div>
      `;
      sessionsBox.appendChild(article);
    });
  } catch (error) {
    sessionsBox.innerHTML = `<p>${escapeHtml(error.message)}</p>`;
  }
}

async function loadPrefill() {
  try {
    const response = await fetch("/api/prefill");
    const data = await response.json();

    if (!response.ok || !data.session) {
      return;
    }

    form.name.value = data.session.name || "";
    form.email.value = data.session.email || "";
    form.password.value = data.session.password || "";
    form.notes.value = data.session.notes || "";
  } catch (_error) {
    // Ignore prefill failures and leave the form untouched.
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]
  ));
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function setActiveJob(jobId) {
  activeJobId = jobId;
  stopJobButton.disabled = !jobId;
}

loadSessions();
loadPrefill();
