// C1-S3: owner-operated, one POST from the already authenticated Reflect staging page.
// Source: d2586a8 frontend / 30abb194 backend. No rebuild, no app mutation,
// no session IDs, account ID, bearer/App Check token or raw response printed.
// On a blocked or ambiguous dispatch, stop and correlate logs before any retry.
(async () => {
  let stage = "origin";
  const guard = Symbol.for("reflect.c1s3.directoryProbe.dispatched");
  const require = condition => { if (!condition) throw new Error("blocked"); };
  const origin = "https://reflect-ai-staging.web.app";
  const mainPath = "/assets/index-DqJVodef.js";
  const chunkPath = "/assets/sessionDeletionService-0Wnnm3qW.js";
  const chunkSha = "285b19c1e2b02c2aa6e5b3389988b889215b956c9e99934e0c27393b3cba2c50";
  let timer;
  try {
    require(location.origin === origin && !globalThis[guard]);
    stage = "loaded-entry";
    const entries = [...document.querySelectorAll('script[type="module"][src]')];
    require(entries.length === 1 && entries[0].src === origin + mainPath);
    require(performance.getEntriesByName(origin + mainPath, "resource").length > 0);
    console.log("LOADED_ENTRY_PASS");

    // Read only the exact chunk needed for SDK export binding.
    stage = "sdk-chunk";
    const chunk = await fetch(origin + chunkPath, {
      cache: "no-store", credentials: "omit", redirect: "error"
    });
    require(chunk.status === 200 && /javascript/i.test(chunk.headers.get("content-type") || ""));
    const bytes = await chunk.arrayBuffer();
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      b => b.toString(16).padStart(2, "0")).join("");
    require(digest === chunkSha);
    const js = new TextDecoder().decode(bytes);
    stage = "sdk-aliases";
    const imports = [...js.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']\.\/index-DqJVodef\.js["']/g)];
    require(imports.length === 1);
    const aliases = new Map();
    for (const specifier of imports[0][1].split(",")) {
      const parts = specifier.trim().split(/\s+as\s+/);
      require(parts.length <= 2 && parts.every(x => /^[\w$]+$/.test(x)));
      const local = parts[1] || parts[0];
      require(!aliases.has(local));
      aliases.set(local, parts[0]);
    }
    const authNames = [...new Set([...js.matchAll(/([\w$]+)\.currentUser\b/g)]
      .map(m => m[1]).filter(name => aliases.has(name)))];
    const tokenPairs = [...new Set([...js.matchAll(/getIdToken\(\s*\)\s*,\s*([\w$]+)\(\s*([\w$]+)\s*\)/g)]
      .filter(m => aliases.has(m[1]) && aliases.has(m[2]))
      .map(m => JSON.stringify([m[1], m[2]])))];
    require(authNames.length === 1 && tokenPairs.length === 1);
    const [tokenFnName, appCheckName] = JSON.parse(tokenPairs[0]);
    require(new Set([authNames[0], tokenFnName, appCheckName]).size === 3);
    stage = "sdk-binding";
    const sdk = await import(origin + mainPath);
    const auth = sdk[aliases.get(authNames[0])];
    const getLimitedUseToken = sdk[aliases.get(tokenFnName)];
    const appCheck = sdk[aliases.get(appCheckName)];
    const user = auth?.currentUser;
    require(auth?.app?.name === "[DEFAULT]" &&
      auth.app.options.projectId === "reflect-ai-staging" &&
      auth.app.options.appId === "1:599679789981:web:d4d8743dbff0fe40af1d74" &&
      appCheck?.app === auth.app && typeof getLimitedUseToken === "function" &&
      user && typeof user.getIdToken === "function");
    console.log("SDK_BINDING_PASS");

    stage = "tokens";
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 15000);
    // Existing Firebase SDK; the limited-use attestation is fresh for this single request.
    const [idToken, attestation] = await Promise.all([
      user.getIdToken(), getLimitedUseToken(appCheck)
    ]);
    require(!controller.signal.aborted && auth.currentUser === user &&
      typeof idToken === "string" && idToken.length > 0 &&
      typeof attestation?.token === "string" && attestation.token.length > 0 &&
      !globalThis[guard]);

    stage = "dispatch";
    globalThis[guard] = true;
    console.log("SIGNED_DIRECTORY_DISPATCH_STARTED");
    const response = await fetch("https://reflect-ai-api-staging.up.railway.app/v1/privacy/session-directory", {
      method: "POST", mode: "cors", credentials: "omit", cache: "no-store",
      redirect: "error", signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + idToken,
        "X-Firebase-AppCheck": attestation.token
      },
      body: JSON.stringify({after: null})
    });
    console.log("HTTP_STATUS:", response.status);
    stage = "response";
    require(response.status === 200);
    const body = await response.json();
    require(!controller.signal.aborted && auth.currentUser === user &&
      body && Object.getPrototypeOf(body) === Object.prototype &&
      Object.keys(body).sort().join(",") === "ids,nextAfter" &&
      Array.isArray(body.ids) && body.ids.length <= 128);
    let prev = null;
    for (const id of body.ids) {
      require(typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) &&
        (prev === null || id > prev));
      prev = id;
    }
    require(body.nextAfter === null || (body.ids.length > 0 && body.nextAfter === prev));
    console.log("DIRECTORY_COUNT:", body.ids.length);
    console.log("HAS_MORE:", body.nextAfter !== null);
    console.log("C1_S3_SIGNED_DIRECTORY_PASS");
  } catch {
    console.log("C1_S3_SIGNED_DIRECTORY_BLOCKED:", stage);
    if (globalThis[guard]) console.log("STOP_AND_CORRELATE_LOGS_BEFORE_RETRY");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
})();
