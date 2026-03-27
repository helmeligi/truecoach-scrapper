const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createSessionStore(dataDir) {
  const sessionsDir = path.join(dataDir, "sessions");
  const exportsDir = path.join(dataDir, "exports");
  const manifestPath = path.join(dataDir, "sessions.json");

  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(exportsDir, { recursive: true });

  function readManifest() {
    if (!fs.existsSync(manifestPath)) {
      return { sessions: [] };
    }

    try {
      return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (_error) {
      return { sessions: [] };
    }
  }

  function writeManifest(manifest) {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  }

  function listSessions() {
    return readManifest().sessions.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }

  function getSession(sessionId) {
    return listSessions().find((session) => session.id === sessionId) || null;
  }

  function upsertSession({ id, name, email, notes, hasSavedCredentials = false }) {
    const manifest = readManifest();
    const now = new Date().toISOString();
    const existing = manifest.sessions.find((session) => session.id === id);

    if (existing) {
      existing.name = name;
      existing.email = email;
      existing.notes = notes || "";
      existing.hasSavedCredentials = hasSavedCredentials;
      existing.updatedAt = now;
    } else {
      manifest.sessions.push({
        id,
        name,
        email,
        notes: notes || "",
        hasSavedCredentials,
        createdAt: now,
        updatedAt: now,
        lastExportAt: null,
        lastSummary: null,
      });
    }

    writeManifest(manifest);
    return getSession(id);
  }

  function updateSessionExport(sessionId, summary) {
    const manifest = readManifest();
    const existing = manifest.sessions.find((session) => session.id === sessionId);
    if (!existing) {
      return null;
    }

    existing.lastExportAt = new Date().toISOString();
    existing.updatedAt = existing.lastExportAt;
    existing.lastSummary = summary;
    writeManifest(manifest);
    return existing;
  }

  function deleteSession(sessionId) {
    const manifest = readManifest();
    const filtered = manifest.sessions.filter((session) => session.id !== sessionId);
    if (filtered.length === manifest.sessions.length) {
      return false;
    }

    const sessionDir = path.join(sessionsDir, sessionId);
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }

    manifest.sessions = filtered;
    writeManifest(manifest);
    return true;
  }

  function ensureSessionPaths(sessionId) {
    const sessionDir = path.join(sessionsDir, sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    return {
      sessionDir,
      storageStatePath: path.join(sessionDir, "storage-state.json"),
    };
  }

  function createSessionId() {
    return crypto.randomUUID();
  }

  return {
    exportsDir,
    createSessionId,
    listSessions,
    getSession,
    upsertSession,
    updateSessionExport,
    deleteSession,
    ensureSessionPaths,
  };
}

module.exports = {
  createSessionStore,
};
