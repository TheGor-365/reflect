"use strict";

// Legacy callable retirement candidate. Preserve the callable name and
// App Check contract for old clients, but never load credentials, Admin SDK,
// Firestore, or a provider handler. No environment variable can re-enable it.
// Deployment/revision retirement is a separate explicitly approved gate.
const { onCall, HttpsError } = require("firebase-functions/v2/https");

exports.reflectAiReply = onCall({
  region: "us-central1",
  enforceAppCheck: true,
  consumeAppCheckToken: true,
  maxInstances: 2,
  concurrency: 2,
  timeoutSeconds: 45,
  memory: "256MiB"
}, async () => {
  throw new HttpsError("failed-precondition", "Reflect AI is disabled.");
});
