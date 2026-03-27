const fs = require("fs");
const path = require("path");

function createCredentialStore({ safeStorage, baseDir }) {
  function getCredentialPath(sessionId) {
    return path.join(baseDir, "sessions", sessionId, "credentials.bin");
  }

  function saveCredentials(sessionId, credentials) {
    if (!safeStorage?.isEncryptionAvailable()) {
      return false;
    }

    const targetPath = getCredentialPath(sessionId);
    const payload = Buffer.from(JSON.stringify(credentials), "utf8");
    const encrypted = safeStorage.encryptString(payload.toString("utf8"));
    fs.writeFileSync(targetPath, encrypted);
    return true;
  }

  function loadCredentials(sessionId) {
    if (!safeStorage?.isEncryptionAvailable()) {
      return null;
    }

    const targetPath = getCredentialPath(sessionId);
    if (!fs.existsSync(targetPath)) {
      return null;
    }

    const encrypted = fs.readFileSync(targetPath);
    const decrypted = safeStorage.decryptString(encrypted);
    return JSON.parse(decrypted);
  }

  function deleteCredentials(sessionId) {
    const targetPath = getCredentialPath(sessionId);
    if (fs.existsSync(targetPath)) {
      fs.rmSync(targetPath, { force: true });
    }
  }

  return {
    saveCredentials,
    loadCredentials,
    deleteCredentials,
  };
}

module.exports = {
  createCredentialStore,
};
