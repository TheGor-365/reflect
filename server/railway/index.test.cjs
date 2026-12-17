"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createRequestListener, createRuntime, STAGE_ORIGIN } = require("./index.cjs");
const { PolicyError } = require("../ai/policy.cjs");

const UID = "a".repeat(80), TOKEN = "x".repeat(90);
const payload = { requestId: "A".repeat(18), message: "Синтетический тест",
  consent: { granted: true, version: "2026-11-07", scope: "one-message" } };
const deps = (overrides = {}) => ({
  ready: () => true,
  allowProvider: () => true,
  authorizeAccount: async auth => auth.uid === UID,
  checkRuntime: async () => true,
  checkProvider: async () => "model-accessible",
  verifyAuth: async () => ({ uid: UID }),
  verifyAppCheck: async () => ({
    // Actual Firebase Admin verifyToken() response uses appId at the top
    // level, not app_id (which is nested in the decoded token).
    appId: "1:599679789981:web:d4d8743dbff0fe40af1d74",
    token: { app_id: "1:599679789981:web:d4d8743dbff0fe40af1d74" },
    alreadyConsumed: false
  }),
  handleReply: async () => ({ text: "Ответ модели", model: "grok-4.3", actualUsdTicks: null }),
  ...overrides
});
async function withServer(options, fn) {
  const server = http.createServer(createRequestListener(options));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await fn("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
const send = (url, options = {}) => fetch(url + "/v1/ai/reply", {
  ...options, method: "POST", headers: {
    origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
    "x-firebase-appcheck": TOKEN, "content-type": "application/json",
    ...options.headers
  }, body: JSON.stringify(payload)
});

test("AI defaults OFF; health does not depend on secrets", async () => {
  assert.equal(typeof createRuntime(), "function");
  await withServer(deps({ ready: () => false }), async url => {
    const health = await fetch(url + "/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "up", aiEnabled: false });
    assert.equal((await send(url)).status, 503);
  });
});
test("healthcheck accepts browser tracking query without an Origin header, not near-miss paths", async () => {
  await withServer(deps({ ready: () => false }), async url => {
    const response = await fetch(url + "/healthz?utm_source=chatgpt.com");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "up", aiEnabled: false });
    const invalid = await fetch(url + "/healthz-other?utm_source=chatgpt.com");
    assert.equal(invalid.status, 403);
    const method = await fetch(url + "/healthz?utm_source=chatgpt.com", { method: "POST" });
    assert.equal(method.status, 403);
  });
});
test("AI endpoint retains strict URL matching even with a query string", async () => {
  let calls = 0;
  await withServer(deps({ handleReply: async () => { calls++; return {}; } }), async url => {
    const response = await fetch(url + "/v1/ai/reply?utm_source=chatgpt.com", {
      method: "POST", headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      }, body: JSON.stringify(payload)
    });
    assert.equal(response.status, 404);
    assert.equal(calls, 0);
  });
});
test("with valid signed tokens the independent xAI egress switch remains OFF", async () => {
  let calls = 0;
  await withServer(deps({
    allowProvider: () => false,
    handleReply: async () => { calls++; return {}; }
  }), async url => {
    const health = await fetch(url + "/healthz?utm_source=chatgpt.com");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "up", aiEnabled: false });
    const response = await send(url);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "provider-disabled" });
  });
  assert.equal(calls, 0);
});
test("a different signed staging user cannot spend provider credits", async () => {
  let providerCalls = 0;
  await withServer(deps({
    authorizeAccount: async auth => auth.uid === "approved-uid-only",
    handleReply: async () => { providerCalls++; return {}; }
  }), async url => {
    const result = await send(url);
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), { error: "permission-denied" });
  });
  assert.equal(providerCalls, 0);
});
test("missing private entitlement is rejected before provider egress", async () => {
  let calls = 0;
  await withServer(deps({
    authorizeAccount: async () => false,
    handleReply: async () => { calls++; return {}; }
  }), async url => {
    const response = await send(url);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "permission-denied" });
  });
  assert.equal(calls, 0);
});
test("private Auth/Firestore lookup outage is safely redacted", async () => {
  let calls = 0;
  await withServer(deps({
    authorizeAccount: async () => { throw Error("PRIVATE_ACCOUNT_LOOKUP_FAILURE"); },
    handleReply: async () => { calls++; return {}; }
  }), async url => {
    const response = await send(url);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "request-failed" });
  });
  assert.equal(calls, 0);
});

test("signed diagnostics probes Auth, App Check, private entitlement and runtime only", async () => {
  let calls = 0, checks = 0;
  await withServer(deps({
    checkRuntime: async () => { checks++; return true; },
    handleReply: async () => { calls++; throw Error("must-not-reach-provider"); }
  }), async url => {
    const reply = await fetch(url + "/v1/ai/diagnostics", {
      method: "POST",
      headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      },
      body: "{}"
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { status: "ready", model: "grok-4.3" });
  });
  assert.equal(calls, 0);
  assert.equal(checks, 1);
});
test("signed xAI model GET probe is separate from paid /reply and works with outbound OFF", async () => {
  let called = 0, paid = 0;
  await withServer(deps({
    allowProvider: () => false,
    checkProvider: async () => { called++; return "model-accessible"; },
    handleReply: async () => { paid++; throw Error("must not call /responses"); }
  }), async url => {
    const response = await fetch(url + "/v1/ai/provider-diagnostics", {
      method: "POST",
      headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      },
      body: "{}"
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "model-accessible", model: "grok-4.3"
    });
  });
  assert.equal(called, 1);
  assert.equal(paid, 0);
});
test("provider model diagnostic denies unauthenticated or non-entitled callers", async () => {
  let calls = 0;
  await withServer(deps({
    authorizeAccount: async () => false,
    checkProvider: async () => { calls++; return "model-accessible"; }
  }), async url => {
    const response = await fetch(url + "/v1/ai/provider-diagnostics", {
      method: "POST",
      headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      },
      body: "{}"
    });
    assert.equal(response.status,403);
  });
  assert.equal(calls,0);
});
test("provider model diagnostic does not call xAI if private runtime is off", async () => {
  let called=0;
  await withServer(deps({
    checkRuntime: async () => false,
    checkProvider: async () => {called++; return "model-accessible";}
  }), async url => {
    const response = await fetch(url + "/v1/ai/provider-diagnostics", {
      method: "POST",
      headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      },
      body: "{}"
    });
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{
      status:"runtime-disabled",model:"grok-4.3"
    });
  });
  assert.equal(called,0);
});
test("diagnostics do not spend when provider switch is off or private flag is off", async () => {
  for (const options of [
    { allowProvider: () => false, checkRuntime: async () => true, status: "outbound-disabled" },
    { allowProvider: () => true, checkRuntime: async () => false, status: "runtime-disabled" }
  ]) {
    let calls = 0;
    await withServer(deps({
      allowProvider: options.allowProvider, checkRuntime: options.checkRuntime,
      handleReply: async () => { calls++; }
    }), async url => {
      const result = await fetch(url + "/v1/ai/diagnostics", {
        method: "POST", headers: {
          origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
          "x-firebase-appcheck": TOKEN, "content-type": "application/json"
        }, body: "{}"
      });
      assert.equal(result.status, 200);
      assert.equal((await result.json()).status, options.status);
    });
    assert.equal(calls, 0);
  }
});
test("revoked account token returns reauthentication-required without a provider call", async () => {
  let calls = 0, attested = 0;
  await withServer(deps({
    verifyAuth: async () => { throw Object.assign(Error("SECRET"), { code: "auth/id-token-revoked" }); },
    verifyAppCheck: async () => { attested++; },
    handleReply: async () => { calls++; }
  }), async url => {
    const reply = await send(url);
    assert.equal(reply.status, 401);
    assert.deepEqual(await reply.json(), { error: "reauthentication-required" });
  });
  assert.equal(attested, 0);
  assert.equal(calls, 0);
});
test("missing Firebase Auth privileges returns specific redacted service error", async () => {
  let calls = 0;
  await withServer(deps({
    verifyAuth: async () => {
      throw Object.assign(Error("PRIVATE_CREDENTIALS"), { code: "auth/insufficient-permission" });
    },
    handleReply: async () => { calls++; }
  }), async url => {
    const reply = await fetch(url + "/v1/ai/diagnostics", {
      method: "POST", headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      }, body: "{}"
    });
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), { error: "auth-permission-missing" });
  });
  assert.equal(calls, 0);
});
test("diagnostics require exactly empty JSON, signed tokens and approved origin", async () => {
  let calls = 0, authCalls = 0;
  await withServer(deps({
    verifyAuth: async () => { authCalls++; return { uid: UID }; },
    handleReply: async () => { calls++; }
  }), async url => {
    const headers = {
      origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
      "x-firebase-appcheck": TOKEN, "content-type": "application/json"
    };
    for (const [body, status] of [['{"message":"private"}',400],['[]',400]]) {
      const result = await fetch(url + "/v1/ai/diagnostics", {
        method: "POST", headers, body
      });
      assert.equal(result.status, status);
    }
    const cross = await fetch(url + "/v1/ai/diagnostics", {
      method:"POST", headers:{...headers,origin:"https://reflect-three.vercel.app"},body:"{}"
    });
    assert.equal(cross.status,403);
  });
  assert.equal(calls,0);
  assert.equal(authCalls,0);
});
test("cross-project Origin is rejected before any token verification", async () => {
  let verified = 0;
  await withServer(deps({ verifyAuth: async () => { verified++; return { uid: UID }; } }), async url => {
    const response = await send(url, { headers: { origin: "https://reflect-three.vercel.app" } });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });
  assert.equal(verified, 0);
});
test("invalid or consumed App Check and missing tokens cannot reach model", async () => {
  let sent = 0;
  await withServer(deps({
    verifyAppCheck: async () => ({ appId: "another-project", alreadyConsumed: true }),
    handleReply: async () => { sent++; return {}; }
  }), async url => {
    assert.equal((await send(url)).status, 401);
    assert.equal((await send(url, { headers: { authorization: "Bearer short" } })).status, 401);
  });
  assert.equal(sent, 0);
});
test("App Check claim app_id alone is not the SDK response and must be rejected", async () => {
  let calls = 0;
  await withServer(deps({
    verifyAppCheck: async () => ({
      app_id: "1:599679789981:web:d4d8743dbff0fe40af1d74",
      alreadyConsumed: false
    }),
    handleReply: async () => { calls++; return {}; }
  }), async url => {
    assert.equal((await send(url)).status, 401);
  });
  assert.equal(calls, 0);
});
test("consumed SDK App Check response is rejected even with a matching appId", async () => {
  let calls = 0;
  await withServer(deps({
    verifyAppCheck: async () => ({
      appId: "1:599679789981:web:d4d8743dbff0fe40af1d74",
      alreadyConsumed: true
    }),
    handleReply: async () => { calls++; return {}; }
  }), async url => {
    assert.equal((await send(url)).status, 401);
  });
  assert.equal(calls, 0);
});
test("diagnostics distinguishes explicit replay denial from attestation outage", async () => {
  for (const [failure, status, code] of [
    [new PolicyError("unauthenticated"),401,"unauthenticated"],
    [new PolicyError("unavailable"),503,"attestation-unavailable"],
    [Error("synthetic-sdk-outage"),503,"attestation-unavailable"]
  ]) {
    let accountCalls=0,providerCalls=0;
    await withServer(deps({
      verifyAppCheck:async()=>{throw failure;},
      authorizeAccount:async()=>{accountCalls++;return true;},
      handleReply:async()=>{providerCalls++;return {};}
    }),async url=>{
      const response=await fetch(url+"/v1/ai/diagnostics",{
        method:"POST",headers:{origin:STAGE_ORIGIN,authorization:"Bearer "+TOKEN,
          "x-firebase-appcheck":TOKEN,"content-type":"application/json"},body:"{}"
      });
      assert.equal(response.status,status);
      assert.deepEqual(await response.json(),{error:code});
    });
    assert.equal(accountCalls,0);
    assert.equal(providerCalls,0);
  }
});
test("authenticated and attested one-message request reaches only injected handler", async () => {
  let calls = 0;
  await withServer(deps({ handleReply: async ({ data, auth }) => {
    calls++;
    assert.deepEqual(data, payload);
    assert.equal(auth.uid, UID);
    return { text: "Готово", model: "grok-4.3" };
  } }), async url => {
    const response = await send(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), STAGE_ORIGIN);
    assert.equal((await response.json()).text, "Готово");
  });
  assert.equal(calls, 1);
});
test("upstream xAI failure statuses expose only bounded category after signed gates", async () => {
  const cases = [
    [400, "xai-invalid-request"], [401, "xai-unauthorized"],
    [403, "xai-forbidden"], [404, "xai-endpoint-not-found"],
    [422, "xai-invalid-request"], [429, "xai-rate-limited"],
    [500, "xai-upstream-error"], [503, "xai-upstream-error"]
  ];
  for (const [status, expected] of cases) {
    await withServer(deps({
      handleReply: async () => {
        const error = new PolicyError("unavailable");
        Object.defineProperty(error, "upstreamHttpStatus", {
          value: status, enumerable: false
        });
        // Simulate a private xAI error body that MUST NOT escape.
        Object.defineProperty(error, "secretMessage", { value: "PRIVATE_RESPONSE" });
        throw error;
      }
    }), async url => {
      const response = await send(url);
      assert.equal(response.status, 502);
      const expectedBody = status === 400 || status === 422
        ? { error: expected, upstreamStatus: status }
        : { error: expected };
      assert.deepEqual(await response.json(), expectedBody);
    });
  }
});
test("upstream statuses cannot bypass the owner entitlement check", async () => {
  let calls=0;
  await withServer(deps({
    authorizeAccount: async () => false,
    handleReply: async () => { calls++; throw new Error("SECRET"); }
  }), async url => {
    const response=await send(url);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "permission-denied" });
  });
  assert.equal(calls,0);
});
test("provider failures are redacted; quota errors are bounded", async () => {
  await withServer(deps({ handleReply: async () => { throw new PolicyError("resource-exhausted"); } }), async url => {
    const response = await send(url);
    assert.equal(response.status, 429);
    assert.deepEqual(await response.json(), { error: "resource-exhausted" });
  });
  await withServer(deps({ handleReply: async () => { throw Error("PRIVATE_PROVIDER_CONTENT"); } }), async url => {
    const response = await send(url);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "request-failed" });
  });
});
test("invalid content type never reaches provider", async () => {
  let calls = 0;
  await withServer(deps({ handleReply: async () => { calls++; } }), async url => {
    assert.equal((await send(url, { headers: { "content-type": "text/plain" } })).status, 400);
  });
  assert.equal(calls, 0);
});
test("CORS preflight only for approved staging origin", async () => {
  await withServer(deps(), async url => {
    const response = await fetch(url + "/v1/ai/reply", {
      method: "OPTIONS", headers: { origin: STAGE_ORIGIN }
    });
    assert.equal(response.status, 204);
  });
});
test("invalid or incomplete provider JSON gets a safe distinct status, not generic 500", async () => {
  await withServer(deps({
    handleReply: async () => {
      const error = new PolicyError("invalid-provider-response");
      Object.defineProperty(error, "secretMessage", { value: "PRIVATE_OUTPUT" });
      throw error;
    }
  }), async url => {
    const response = await send(url);
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.deepEqual(body, { error: "invalid-provider-response" });
    assert.equal(JSON.stringify(body).includes("PRIVATE_OUTPUT"), false);
  });
});


test("P0: signed owner receipt lookup is free even with paid outbound disabled", async () => {
  let reads = 0, paid = 0, entitlement = 0;
  await withServer(deps({
    attemptRecoveryEnabled: true,
    allowProvider: () => false,
    authorizeAccount: async auth => {
      entitlement++;
      return auth.uid === UID;
    },
    handleAttemptStatus: async (data, uid) => {
      reads++;
      assert.equal(uid, UID);
      assert.deepEqual(data, {
        sessionId: "private-session-abc", sourceTurnId: "user-original-1234567890"
      });
      return {
        sessionId: data.sessionId, sourceTurnId: data.sourceTurnId,
        status: "failed_after_provider", billedPossible: true, canRetry: true,
        errorCode: "invalid-provider-response", requestId: "request-original-0001",
        assistantTurnId: null
      };
    },
    handleReply: async () => { paid++; throw Error("PROVIDER_MUST_NOT_RUN"); }
  }), async url => {
    const response = await fetch(url + "/v1/ai/attempt-status", {
      method: "POST",
      headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      },
      body: JSON.stringify({
        sessionId: "private-session-abc", sourceTurnId: "user-original-1234567890"
      })
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).status, "failed_after_provider");
  });
  assert.equal(paid, 0);
  assert.equal(reads, 1);
  assert.equal(entitlement, 1);
});

test("P0: status endpoint remains 404 with private feature flag OFF", async () => {
  let calls = 0;
  await withServer(deps({
    handleAttemptStatus: async () => { calls++; return {}; }
  }), async url => {
    const response = await fetch(url + "/v1/ai/attempt-status", {
      method: "POST", headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      }, body: JSON.stringify({
        sessionId: "owner-session", sourceTurnId: "user-original-1234567890"
      })
    });
    assert.equal(response.status, 404);
  });
  assert.equal(calls, 0);
});

test("P0: consumed attestation, foreign origin and denied entitlement cannot read receipts", async () => {
  for (const options of [
    { verifyAppCheck: async () => ({
      appId: "1:599679789981:web:d4d8743dbff0fe40af1d74",
      alreadyConsumed: true
    }), expected: 401 },
    { authorizeAccount: async () => false, expected: 403 },
    { expected: 403, badOrigin: true }
  ]) {
    let reads = 0;
    await withServer(deps({
      attemptRecoveryEnabled: true, ...options,
      handleAttemptStatus: async () => { reads++; return {}; }
    }), async url => {
      const response = await fetch(url + "/v1/ai/attempt-status", {
        method: "POST",
        headers: {
          origin: options.badOrigin ? "https://another-site.invalid" : STAGE_ORIGIN,
          authorization: "Bearer " + TOKEN,
          "x-firebase-appcheck": TOKEN, "content-type": "application/json"
        }, body: JSON.stringify({
          sessionId: "owner-session", sourceTurnId: "user-original-1234567890"
        })
      });
      assert.equal(response.status, options.expected);
    });
    assert.equal(reads, 0);
  }
});

test("M3d context reply is 404 by default and never reaches existing /reply", async () => {
  let regular = 0;
  await withServer(deps({ handleReply: async () => {
    regular++; return {};
  }}), async url => {
    const response = await fetch(url + "/v1/ai/session-memory-reply", {
      method: "POST",
      headers: { origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(response.status, 404);
  });
  assert.equal(regular, 0);
});

test("M3d new route uses signed same-owner Railway gates and an independent handler", async () => {
  let memory = 0, regular = 0, seen = null;
  await withServer(deps({
    contextReplyEnabled: true,
    handleContextReply: async request => {
      memory++; seen = request;
      return { text: "Синтетический ответ", historyUsed: true };
    },
    handleReply: async () => { regular++; throw Error("not-existing-route"); }
  }), async url => {
    const response = await fetch(url + "/v1/ai/session-memory-reply", {
      method: "POST",
      headers: { origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ test: "safe synthetic data" })
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).historyUsed, true);
  });
  assert.equal(memory, 1);
  assert.equal(regular, 0);
  assert.equal(seen.auth.uid, UID);
  assert.equal(seen.app.alreadyConsumed, false);
  assert.equal(seen.app.appId, "1:599679789981:web:d4d8743dbff0fe40af1d74");
});

test("M3d context reply refuses egress OFF, expired account or consumed App Check", async () => {
  const cases = [
    { allowProvider: () => false, expected: 503 },
    { authorizeAccount: async () => false, expected: 403 },
    { verifyAppCheck: async () => ({
      appId: "1:599679789981:web:d4d8743dbff0fe40af1d74",
      alreadyConsumed: true
    }), expected: 401 }
  ];
  for (const { expected, ...override } of cases) {
    let calls = 0;
    await withServer(deps({
      contextReplyEnabled: true, handleContextReply: async () => {
        calls++; throw Error("unreachable");
      },
      ...override
    }), async url => {
      const response = await fetch(url + "/v1/ai/session-memory-reply", {
        method: "POST",
        headers: { origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
          "x-firebase-appcheck": TOKEN, "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      assert.equal(response.status, expected);
    });
    assert.equal(calls, 0);
  }
});

test("M3d query params and third-party Origin cannot reach history handler", async () => {
  let calls = 0;
  await withServer(deps({
    contextReplyEnabled: true,
    handleContextReply: async () => { calls++; return {}; }
  }), async url => {
    const options = {
      method: "POST",
      headers: { origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json" },
      body: JSON.stringify(payload)
    };
    assert.equal((await fetch(url + "/v1/ai/session-memory-reply?src=other",
      options)).status, 404);
    assert.equal((await fetch(url + "/v1/ai/session-memory-reply", {
      ...options, headers: { ...options.headers, origin: "https://other.invalid" }
    })).status, 403);
  });
  assert.equal(calls, 0);
});


test("R2: legacy R7 reply stays compatible while receipt-enabled R8 uses an independent path", async () => {
  let legacy = 0, recovered = 0, statusReads = 0, seenRecovery = null;
  await withServer(deps({
    attemptRecoveryEnabled: true,
    handleReply: async data => {
      legacy++;
      assert.equal(data.data.sessionId, undefined);
      return { text: "Legacy R7 synthetic", model: "grok-4.3" };
    },
    handleRecoveryReply: async data => {
      recovered++;
      seenRecovery = data;
      return { text: "R8 synthetic", model: "grok-4.3",
        persistedByServer: true, sourceTurnId: "user-original-1234567890" };
    },
    handleAttemptStatus: async data => {
      statusReads++;
      return { status: "not_tracked", billedPossible: true,
        canRetry: true, sessionId: data.sessionId, sourceTurnId: data.sourceTurnId };
    }
  }), async url => {
    const headers = { origin: STAGE_ORIGIN,
      authorization: "Bearer " + TOKEN, "x-firebase-appcheck": TOKEN,
      "content-type": "application/json" };
    const old = await fetch(url + "/v1/ai/reply", {
      method: "POST", headers, body: JSON.stringify(payload)
    });
    assert.equal(old.status, 200);
    assert.equal((await old.json()).text, "Legacy R7 synthetic");
    const recoveredReply = await fetch(url + "/v1/ai/reply-recovery", {
      method: "POST", headers, body: JSON.stringify({
        ...payload, sessionId: "session-123",
        sourceTurnId: "user-original-1234567890", retryConfirmed: true
      })
    });
    assert.equal(recoveredReply.status, 200);
    assert.equal((await recoveredReply.json()).persistedByServer, true);
    assert.equal(seenRecovery.auth.uid, UID);
    assert.equal(seenRecovery.app.alreadyConsumed, false);
    const receipt = await fetch(url + "/v1/ai/attempt-status", {
      method: "POST", headers, body: JSON.stringify({
        sessionId: "session-123", sourceTurnId: "user-original-1234567890"
      })
    });
    assert.equal(receipt.status, 200);
    assert.equal((await receipt.json()).status, "not_tracked");
  });
  assert.equal(legacy, 1);
  assert.equal(recovered, 1);
  assert.equal(statusReads, 1);
});

test("R2: disabled recovery path is 404 and never touches legacy billable handler", async () => {
  let legacy = 0, recovered = 0;
  await withServer(deps({
    handleReply: async () => { legacy++; return {}; },
    handleRecoveryReply: async () => { recovered++; return {}; }
  }), async url => {
    const response = await fetch(url + "/v1/ai/reply-recovery", {
      method: "POST", headers: {
        origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
        "x-firebase-appcheck": TOKEN, "content-type": "application/json"
      }, body: JSON.stringify(payload)
    });
    assert.equal(response.status, 404);
  });
  assert.equal(legacy, 0);
  assert.equal(recovered, 0);
});

test("R2: new route cannot bypass egress, account entitlement, consumed App Check or exact origin", async () => {
  const cases = [
    { allowProvider: () => false, expected: 503 },
    { authorizeAccount: async () => false, expected: 403 },
    { verifyAppCheck: async () => ({ appId: "1:599679789981:web:d4d8743dbff0fe40af1d74",
      alreadyConsumed: true }), expected: 401 },
    { origin: "https://other.invalid", expected: 403 }
  ];
  for (const { expected, origin, ...override } of cases) {
    let paid = 0, legacy = 0;
    await withServer(deps({
      attemptRecoveryEnabled: true,
      handleRecoveryReply: async () => { paid++; throw Error("provider-must-not-run"); },
      handleReply: async () => { legacy++; throw Error("provider-must-not-run"); },
      ...override
    }), async url => {
      const response = await fetch(url + "/v1/ai/reply-recovery", {
        method: "POST", headers: { origin: origin || STAGE_ORIGIN,
          authorization: "Bearer " + TOKEN,
          "x-firebase-appcheck": TOKEN, "content-type": "application/json"
        }, body: JSON.stringify(payload)
      });
      assert.equal(response.status, expected);
      assert.equal(paid, 0);
      assert.equal(legacy, 0);
    });
  }
});

test("R2: new route is exact-match, OPTIONS CORS is allowed for signed staging origin", async () => {
  let hits = 0;
  await withServer(deps({
    attemptRecoveryEnabled: true,
    handleRecoveryReply: async () => { hits++; return {}; }
  }), async url => {
    const options = { method: "POST", headers: {
      origin: STAGE_ORIGIN, authorization: "Bearer " + TOKEN,
      "x-firebase-appcheck": TOKEN, "content-type": "application/json"
    }, body: JSON.stringify(payload) };
    assert.equal((await fetch(url + "/v1/ai/reply-recovery?tracking=true",
      options)).status, 404);
    const preflight = await fetch(url + "/v1/ai/reply-recovery", {
      method: "OPTIONS", headers: { origin: STAGE_ORIGIN }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), STAGE_ORIGIN);
    assert.equal(hits, 0);
  });
});

test("R2: missing recovery handler fails closed without falling back to legacy", async () => {
  let calls=0;
  await withServer(deps({attemptRecoveryEnabled:true,handleReply:async()=>{calls++;return {};}}),async url=>{
    const response=await fetch(url+"/v1/ai/reply-recovery",{
      method:"POST",headers:{origin:STAGE_ORIGIN,authorization:"Bearer "+TOKEN,
        "x-firebase-appcheck":TOKEN,"content-type":"application/json"},body:JSON.stringify(payload)
    });
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:"unavailable"});
  });
  assert.equal(calls,0);
});

test("explicit hosted prototype launch requires owner manifest, approved exact source and provider-free environment",()=>{
  const {verifyPrototypeLaunch}=require("./index.cjs");
  const {PROTOTYPE_FLAGS}=require("../../scripts/staging-release-guard.cjs");
  const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
  const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
  const root=path.resolve(__dirname,"../..");
  const source="a".repeat(40),rules="tests/staging/firestore.prototype-isolation.candidate.rules";
  const manifest={profile:"prototype-isolated-v1",deployable:false,sourceHead:source,
    publicConfigKind:"owner-public-config",publicConfigSha256:"b".repeat(64),
    distSha256:"c".repeat(64),distFiles:5,toolchain:{node:"v22.23.5",npm:"10.9.9"},
    flags:PROTOTYPE_FLAGS,rulesPath:rules,rulesConfigPath:"firebase.prototype-rules.json"};
  for(const [field,file] of Object.entries({rulesSha256:rules,rulesConfigSha256:"firebase.prototype-rules.json",hostingConfigSha256:"firebase.staging.json",
    railwayEntrySha256:"server/railway/index.cjs",railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",
    lockSha256:"package-lock.json",serverPackageSha256:"server/package.json",serverLockSha256:"server/package-lock.json"}))
    manifest[field]=hash(fs.readFileSync(path.join(root,file)));
  const env={RAILWAY_GIT_COMMIT_SHA:source,REFLECT_PROTOTYPE_RELEASE_APPROVED_SHA:source,
    REFLECT_AI_APPROVED_PROJECT:"reflect-ai-staging",REFLECT_AI_APP_CHECK_APP_ID:"1:599679789981:web:d4d8743dbff0fe40af1d74",
    REFLECT_AI_ALLOWED_ORIGIN:STAGE_ORIGIN};
  const withManifest=m=>{const raw=JSON.stringify(m);return {...env,REFLECT_PROTOTYPE_RELEASE_MANIFEST:raw,
    REFLECT_PROTOTYPE_RELEASE_MANIFEST_SHA256:hash(raw)};};
  const good=withManifest(manifest);
  assert.equal(verifyPrototypeLaunch(good,"v22.23.5"),source);
  for(const bad of [{...good,REFLECT_XAI_KEY:""},{...good,REFLECT_AI_ENABLED:"yes"},
    {...good,REFLECT_PROTOTYPE_RELEASE_APPROVED_SHA:undefined},{...good,RAILWAY_GIT_COMMIT_SHA:"b".repeat(40)},
    {...good,REFLECT_PROTOTYPE_RELEASE_MANIFEST_SHA256:"0".repeat(64)},
    withManifest({...manifest,publicConfigKind:"synthetic-ci"}),withManifest({...manifest,rulesSha256:"0".repeat(64)}),
    withManifest({...manifest,rulesConfigSha256:"0".repeat(64)}),
    withManifest({...manifest,rulesConfigPath:"server/hosted/firebase.json"}),
    withManifest({...manifest,serverLockSha256:"0".repeat(64)}),
    withManifest({...manifest,flags:{...PROTOTYPE_FLAGS,VITE_ENABLE_REFLECT_RAILWAY_AI:"true"}})])
    assert.throws(()=>verifyPrototypeLaunch(bad,"v22.23.5"),/^Error: prototype-launch-refused$/);
  assert.throws(()=>verifyPrototypeLaunch(good,"v25.2.1"),/prototype-launch-refused/);
});
test("hosted isolated route allowlist denies all preview, recovery and provider routes before dispatch",async()=>{
  const {createPrototypeHostedListener}=require("./index.cjs");
  const seen=[];
  const listener=createPrototypeHostedListener((req,res)=>{seen.push(req.url);res.writeHead(204);res.end();});
  const probe=async(url,method="POST")=>{
    const res={writeHead(status){this.status=status;},end(){}};
    await listener({url,method,headers:{origin:STAGE_ORIGIN}},res);
    return res.status;
  };
  for(const url of ["/v1/privacy/context-preview","/v1/ai/session-memory-preview","/v1/ai/attempt-status",
    "/v1/ai/reply","/v1/ai/reply-recovery","/v1/ai/session-memory-reply","/v1/privacy/context-consent?x=1","/v1/privacy/session-directory?x=1","/v1/ai/diagnostics"]){
    assert.equal(await probe(url),404,url);assert.equal(await probe(url,"OPTIONS"),404,url);
  }
  assert.deepEqual(seen,[]);
  assert.equal(await probe("/healthz","GET"),204);
  for(const url of ["/v1/privacy/context-consent","/v1/privacy/session-deletion","/v1/ai/goal-acceptance","/v1/privacy/session-directory"]){
    assert.equal(await probe(url),204);assert.equal(await probe(url,"OPTIONS"),204);
    assert.equal(await probe(url,"GET"),404);
  }
  assert.equal(seen.length,9);
  console.log("C1_S3_PROTOTYPE_HOSTED_LAUNCH_CONTRACT_PASS");
});

test("synthetic AI candidate exposes recovery and approved memory only, not legacy or provider diagnostics",async()=>{
  const {createSyntheticAiHostedListener}=require("./index.cjs");
  const seen=[];
  const listener=createSyntheticAiHostedListener((req,res)=>{seen.push(req.url);res.writeHead(204);res.end();});
  async function probe(url,method="POST"){
    const res={writeHead(status){this.status=status;},end(){}};
    await listener({url,method,headers:{origin:STAGE_ORIGIN}},res);
    return res.status;
  }
  for(const url of ["/v1/ai/reply","/v1/ai/provider-diagnostics","/v1/privacy/context-preview",
    "/v1/ai/reply-recovery?x=1","/v1/ai/session-memory-reply/","/v1/privacy/session-directory/","/v1/ai/unknown"]){
    assert.equal(await probe(url),404,url);
    assert.equal(await probe(url,"OPTIONS"),404,url);
  }
  assert.deepEqual(seen,[]);
  assert.equal(await probe("/healthz","GET"),204);
  for(const url of ["/v1/privacy/session-deletion","/v1/privacy/context-consent","/v1/ai/goal-acceptance","/v1/privacy/session-directory",
    "/v1/ai/diagnostics","/v1/ai/attempt-status","/v1/ai/reply-recovery",
    "/v1/ai/session-memory-preview","/v1/ai/session-memory-reply"]){
    assert.equal(await probe(url),204,url);
    assert.equal(await probe(url,"OPTIONS"),204,url);
    assert.equal(await probe(url,"GET"),404,url);
  }
  assert.equal(seen.length,19);
  console.log("C1_S3_SYNTHETIC_AI_HTTP_BOUNDARY_PASS");
});

test("synthetic AI owner artifact identity binds distinct profile, exact source and bytes without launch authority",()=>{
 const {verifySyntheticAiOwnerArtifact,verifyPrototypeLaunch,verifySyntheticAiLaunch,isSyntheticAiLaunchApproval}=require("./index.cjs");
 const {SYNTHETIC_AI_FLAGS}=require("../../scripts/staging-release-guard.cjs");
 const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
 const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
 const root=path.resolve(__dirname,"../.."),source="a".repeat(40);
 const rules="tests/staging/firestore.prototype-isolation.candidate.rules";
 const manifest={profile:"synthetic-ai-qa-v1",deployable:false,sourceHead:source,
  publicConfigKind:"owner-public-config",publicConfigSha256:"b".repeat(64),
  distSha256:"c".repeat(64),distFiles:5,toolchain:{node:"v22.23.5",npm:"10.9.9"},
  flags:SYNTHETIC_AI_FLAGS,rulesPath:rules,rulesConfigPath:"firebase.prototype-rules.json"};
 for(const [field,file] of Object.entries({rulesSha256:rules,rulesConfigSha256:"firebase.prototype-rules.json",
  hostingConfigSha256:"firebase.staging.json",railwayEntrySha256:"server/railway/index.cjs",
  railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",lockSha256:"package-lock.json",
  serverPackageSha256:"server/package.json",serverLockSha256:"server/package-lock.json"}))
  manifest[field]=hash(fs.readFileSync(path.join(root,file)));
 const env={RAILWAY_GIT_COMMIT_SHA:source,REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA:source,
  REFLECT_AI_APPROVED_PROJECT:"reflect-ai-staging",REFLECT_AI_APP_CHECK_APP_ID:"1:599679789981:web:d4d8743dbff0fe40af1d74",
  REFLECT_AI_ALLOWED_ORIGIN:STAGE_ORIGIN};
 const bind=m=>{const raw=JSON.stringify(m);return {...env,REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST:raw,
  REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256:hash(raw)};};
 const good=bind(manifest);
 assert.equal(verifySyntheticAiOwnerArtifact(good,"v22.23.5"),source);
 assert.throws(()=>verifyPrototypeLaunch({...good,REFLECT_PROTOTYPE_RELEASE_APPROVED_SHA:source,
  REFLECT_PROTOTYPE_RELEASE_MANIFEST:good.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST,
  REFLECT_PROTOTYPE_RELEASE_MANIFEST_SHA256:good.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256},"v22.23.5"),/prototype-launch-refused/);
 for(const bad of [{...good,REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA:undefined},
  {...good,RAILWAY_GIT_COMMIT_SHA:"f".repeat(40)},{...good,REFLECT_XAI_KEY:""},
  {...good,REFLECT_AI_ENABLED:"yes"},{...good,REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256:"0".repeat(64)},
  bind({...manifest,publicConfigKind:"synthetic-ci"}),bind({...manifest,deployable:true}),
  bind({...manifest,railwayCandidateSha256:"0".repeat(64)}),bind({...manifest,profile:"prototype-isolated-v1"}),
  bind({...manifest,flags:{...SYNTHETIC_AI_FLAGS,VITE_ENABLE_REFLECT_AI_RECOVERY:"false"}})])
  assert.throws(()=>verifySyntheticAiOwnerArtifact(bad,"v22.23.5"),/synthetic-ai-artifact-refused/);
 console.log("C1_S3_SYNTHETIC_AI_OWNER_ARTIFACT_IDENTITY_PASS");
 const now=Date.UTC(2026,11,8);
 const scope={sourceHead:source,manifestSha256:good.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256,
  uid:"fixture-owner",bodySha256:["d".repeat(64)],expiresAtMs:now+60000};
 const launch=s=>{const raw=JSON.stringify(s);return {...good,REFLECT_SYNTHETIC_AI_XAI_KEY:"fixture-never-used",
  REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE:raw,REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:hash(raw)};};
 const approved=launch(scope),verified=verifySyntheticAiLaunch(approved,"v22.23.5",now);
 assert.equal(verified.source,source);
 assert.equal(isSyntheticAiLaunchApproval(verified),true);
 assert.equal(isSyntheticAiLaunchApproval({...verified}),false);
 assert.ok(Object.isFrozen(verified.scope.bodySha256));
 for(const bad of [good,{...approved,REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:"0".repeat(64)},
  {...approved,REFLECT_XAI_KEY:""}, {...approved,FIRESTORE_EMULATOR_HOST:""},
  launch({...scope,sourceHead:"f".repeat(40)}),launch({...scope,manifestSha256:"f".repeat(64)}),
  launch({...scope,expiresAtMs:now}),launch({...scope,expiresAtMs:now+3600001}),
  launch({...scope,bodySha256:[]}),launch({...scope,bodySha256:["d".repeat(64),"d".repeat(64)]}),
  launch({...scope,unexpected:true})])
  assert.throws(()=>verifySyntheticAiLaunch(bad,"v22.23.5",now),/synthetic-ai-launch-refused/);
 const persistent={sourceHead:source,manifestSha256:good.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256,
  uid:"fixture-owner",mode:"owner-on-demand-v1"};
 const verifiedPersistent=verifySyntheticAiLaunch(launch(persistent),"v22.23.5",now);
 assert.deepEqual(verifiedPersistent.scope,{uid:"fixture-owner",mode:"owner-on-demand-v1"});
 assert.ok(Object.isFrozen(verifiedPersistent.scope));
 assert.equal(isSyntheticAiLaunchApproval(verifiedPersistent),true);
 assert.equal(isSyntheticAiLaunchApproval({...verifiedPersistent}),false);
 assert.deepEqual(verifySyntheticAiLaunch(launch(persistent),"v22.23.5",now+86400000).scope,verifiedPersistent.scope);
 for(const bad of [launch({...persistent,uid:"*"}),launch({...persistent,mode:"unknown"}),
  launch({...persistent,expiresAtMs:now+60000}),launch({...persistent,bodySha256:[]}),
  launch({...persistent,sourceHead:"f".repeat(40)}),launch({...persistent,manifestSha256:"f".repeat(64)}),
  {...launch(persistent),REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:"0".repeat(64)},
  {...launch(persistent),FIREBASE_APPCHECK_DEBUG_TOKEN:""},
  {...launch(persistent),REFLECT_XAI_KEY:""}])
  assert.throws(()=>verifySyntheticAiLaunch(bad,"v22.23.5",now),/synthetic-ai-launch-refused/);
 // Staging owner grant stays identical across ordinary code releases.
 const unchanged=launch(persistent);
 const nextSource="e".repeat(40);
 const nextEnv={...unchanged,RAILWAY_GIT_COMMIT_SHA:nextSource};
 const next=verifySyntheticAiLaunch(nextEnv,"v22.23.5",now+86400000);
 assert.equal(next.source,nextSource);
 assert.deepEqual(next.scope,verifiedPersistent.scope);
 assert.equal(isSyntheticAiLaunchApproval(next),true);
 assert.throws(()=>verifySyntheticAiOwnerArtifact(nextEnv,"v22.23.5"),/synthetic-ai-artifact-refused/);
 assert.throws(()=>verifySyntheticAiLaunch({...approved,RAILWAY_GIT_COMMIT_SHA:nextSource},"v22.23.5",now),/synthetic-ai-launch-refused/);
 // Simulate the recorded historical code/lock bytes of an earlier release.
 const historical=bind({...manifest,railwayEntrySha256:"1".repeat(64),railwayCandidateSha256:"2".repeat(64),
  lockSha256:"3".repeat(64),serverPackageSha256:"4".repeat(64),serverLockSha256:"5".repeat(64)});
 const anchor=(m)=>{const raw=JSON.stringify({...persistent,manifestSha256:m.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256});
  return {...m,RAILWAY_GIT_COMMIT_SHA:nextSource,REFLECT_SYNTHETIC_AI_XAI_KEY:"fixture-never-used",
   REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE:raw,REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:hash(raw)};};
 assert.equal(verifySyntheticAiLaunch(anchor(historical),"v22.23.5",now).source,nextSource);
 for(const field of ["rulesSha256","rulesConfigSha256","hostingConfigSha256"]){
  assert.throws(()=>verifySyntheticAiLaunch(anchor(bind({...manifest,[field]:"0".repeat(64)})),"v22.23.5",now),/synthetic-ai-launch-refused/);
 }
 for(const bad of [{...nextEnv,REFLECT_AI_APPROVED_PROJECT:"production"},
  {...nextEnv,REFLECT_AI_ALLOWED_ORIGIN:"https://example.com"},
  {...nextEnv,REFLECT_AI_APP_CHECK_APP_ID:"wrong"},
  {...nextEnv,REFLECT_XAI_OUTBOUND_ENABLED:"yes"},
  {...nextEnv,RAILWAY_GIT_COMMIT_SHA:""},
  {...nextEnv,REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA:nextSource},
  {...nextEnv,REFLECT_SYNTHETIC_AI_XAI_KEY:undefined,REFLECT_XAI_KEY:""},
  anchor(bind({...manifest,publicConfigKind:"synthetic-ci"})),
  anchor(bind({...manifest,railwayEntrySha256:"not-a-hash"})),
  anchor(bind({...manifest,flags:{...SYNTHETIC_AI_FLAGS,VITE_ENABLE_REFLECT_AI_RECOVERY:"false"}}))]){
  assert.throws(()=>verifySyntheticAiLaunch(bad,"v22.23.5",now),/synthetic-ai-launch-refused/);
 }
 assert.throws(()=>verifySyntheticAiLaunch(nextEnv,"v25.2.1",now),/synthetic-ai-launch-refused/);
 // A new directory artifact binds the exact source without replacing or
 // widening the existing persistent AI authorization.
 const {SESSION_DIRECTORY_OWNER_PROFILE,SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_RULES,
  SESSION_DIRECTORY_RULES_CONFIG}=require("../../scripts/staging-release-guard.cjs");
 const directoryManifest={...manifest,profile:SESSION_DIRECTORY_OWNER_PROFILE,sourceHead:nextSource,
  flags:SESSION_DIRECTORY_FLAGS,rulesPath:SESSION_DIRECTORY_RULES,rulesConfigPath:SESSION_DIRECTORY_RULES_CONFIG};
 for(const [field,file] of Object.entries({
  rulesSha256:SESSION_DIRECTORY_RULES,rulesConfigSha256:SESSION_DIRECTORY_RULES_CONFIG,
  directoryClientSha256:"src/api/sessionDirectoryService.js",
  directorySubscriptionSha256:"src/hooks/sessionDirectorySubscription.js",
  directoryExportSha256:"src/security/ownerDataExport.js",
  directoryTransportSha256:"server/privacy/provenanceRetentionDeletionHttp.cjs",
  directoryRetentionSha256:"server/privacy/provenanceRetention.cjs",
  directoryQuotaSha256:"server/privacy/contextPreviewQuota.cjs",
  directoryPersistenceSha256:"src/features/Sessions/sessionPersistence.js",
  directoryHookSha256:"src/hooks/useFirestore.js",
  releaseGuardSha256:"scripts/staging-release-guard.cjs"}))
  directoryManifest[field]=hash(fs.readFileSync(path.join(root,file)));
 const prefix="REFLECT_SESSION_DIRECTORY_RELEASE_";
 function cutover(m=directoryManifest,overrides={},base=nextEnv){
  const raw=JSON.stringify(m);
  const a=JSON.stringify({mode:"session-directory-cutover-v1",sourceHead:nextSource,
   manifestSha256:hash(raw),priorScopeSha256:nextEnv.REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256,...overrides});
  return {...base,[prefix+"MANIFEST"]:raw,[prefix+"MANIFEST_SHA256"]:hash(raw),
   [prefix+"APPROVAL"]:a,[prefix+"APPROVAL_SHA256"]:hash(a)};
 }
 const newGrant=verifySyntheticAiLaunch(cutover(),"v22.23.5",now);
 assert.deepEqual(newGrant.scope,verifiedPersistent.scope);
 assert.deepEqual(newGrant.directoryCutover,{sourceHead:nextSource,
  manifestSha256:hash(JSON.stringify(directoryManifest))});
 assert.ok(Object.isFrozen(newGrant.directoryCutover));
 for(const bad of [
  cutover({...directoryManifest,publicConfigKind:"synthetic-ci"}),
  cutover({...directoryManifest,profile:"session-directory-ci-v1"}),
  cutover({...directoryManifest,rulesSha256:"0".repeat(64)}),
  cutover({...directoryManifest,directoryQuotaSha256:"0".repeat(64)}),
  cutover({...directoryManifest,flags:{...SESSION_DIRECTORY_FLAGS,VITE_ENABLE_REFLECT_SESSION_DIRECTORY:"false"}}),
  cutover(directoryManifest,{uid:"another-owner"}),
  cutover(directoryManifest,{priorScopeSha256:"0".repeat(64)}),
  cutover(directoryManifest,{sourceHead:"0".repeat(40)}),
  {...cutover(),RAILWAY_GIT_COMMIT_SHA:"f".repeat(40)},
  {...nextEnv,[prefix+"MANIFEST"]:JSON.stringify(directoryManifest)},
  {...cutover(),[prefix+"APPROVAL_SHA256"]:"0".repeat(64)},
  {...cutover(),[prefix+"UNEXPECTED"]:"yes"},
  cutover(directoryManifest,{},approved)
 ])assert.throws(()=>verifySyntheticAiLaunch(bad,"v22.23.5",now),/synthetic-ai-launch-refused/);
 assert.equal(verifySyntheticAiLaunch(nextEnv,"v22.23.5",now).directoryCutover,undefined);
 console.log("C1_S3_DIRECTORY_CUTOVER_OWNER_SCOPE_PASS");
 console.log("C1_STAGING_PERSISTENT_OWNER_RELEASE_PASS");
 console.log("C1_S3_OWNER_ON_DEMAND_LAUNCH_SCOPE_PASS");
 console.log("C1_S3_SYNTHETIC_AI_LAUNCH_SCOPE_PASS");
});

test("A4 gateway exposes only whitelisted local capacity category, no limits or balance",async()=>{
 const {CAPACITY_CODES,failCapacity}=require("../ai/policy.cjs");
 for(const category of CAPACITY_CODES){
  await withServer(deps({handleReply:async()=>failCapacity(category)}),async url=>{
   const response=await send(url);
   assert.equal(response.status,429);assert.deepEqual(await response.json(),{error:category});
  });
 }
});

 test("directory preflight refuses forged or missing launch approval before credential access",async()=>{
 const {inspectSessionDirectoryForApprovedOwner}=require("./index.cjs");
 for(const approval of [null,undefined,{scope:{uid:"fixture-owner",mode:"owner-on-demand-v1"}}])
  await assert.rejects(inspectSessionDirectoryForApprovedOwner({approval,readCredential:()=>assert.fail("credential read")}),/directory-preflight-refused/);
});
