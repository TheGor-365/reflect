"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PolicyError } = require("./policy.cjs");
const { MODEL, ENDPOINT } = require("./xaiContract.cjs");
const {
  createXaiProviderAdapter, MAX_RESPONSE_BYTES, MAX_TIMEOUT_MS
} = require("./xaiProviderAdapter.cjs");

const FAKE_KEY = "xai-" + "A".repeat(40); // Generated fixture, not a credential.
const reply = (overrides = {}) => ({
  model: MODEL,
  status: "completed",
  output: [{
    type: "message", role: "assistant",
    content: [{ type: "output_text", text: "Задайте себе один вопрос." }]
  }],
  usage: { input_tokens: 210, output_tokens: 28 },
  ...overrides
});
const success = (payload = reply()) => new Response(JSON.stringify(payload), {
  status: 200, headers: { "content-type": "application/json; charset=utf-8" }
});
const denied = code => error =>
  error instanceof PolicyError && error.code === code &&
  error.message === "AI request rejected by server policy.";

test("requires explicitly injected server transport and secret reader", () => {
  for (const config of [
    {}, { transport: fetch }, { readSecret: () => FAKE_KEY },
    { transport: null, readSecret: () => FAKE_KEY },
    { transport: async () => success(), readSecret: () => FAKE_KEY,
      timeoutMs: MAX_TIMEOUT_MS + 1 },
    { transport: async () => success(), readSecret: () => FAKE_KEY,
      timeoutMs: -1 }
  ]) assert.throws(() => createXaiProviderAdapter(config),
    denied("unsafe-environment"));
});

test("one explicit message, locked model and provider endpoint; no history or tools", async () => {
  let calls = 0, keyReads = 0;
  const adapter = createXaiProviderAdapter({
    readSecret: () => { keyReads++; return FAKE_KEY; },
    transport: async (url, options) => {
      calls++;
      assert.equal(url, ENDPOINT);
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + FAKE_KEY);
      assert.equal(options.headers["Content-Type"], "application/json");
      assert.ok(options.signal instanceof AbortSignal);
      const body = JSON.parse(options.body);
      assert.equal(body.model, "grok-4.3");
      assert.equal(body.store, false);
      for (const optional of ["stream", "tools", "tool_choice", "truncation"]) {
        assert.equal(Object.hasOwn(body, optional), false);
      }
      assert.deepEqual(Object.keys(body).sort(),
        ["model", "input", "store", "max_output_tokens", "reasoning"].sort());
      assert.deepEqual(body.reasoning, { effort: "none" });
      assert.equal(body.max_output_tokens, 512);
      assert.deepEqual(body.input.map(item => item.role), ["system", "user"]);
      assert.equal(body.input[1].content, "Только одна мысль");
      for (const forbidden of [
        "uid", "providerKey", "diary", "history", "sessionId",
        "previous_response_id", "profile", "email"
      ]) {
        assert.equal(Object.hasOwn(body, forbidden), false);
      }
      return success();
    }
  });
  const result = await adapter.invoke(" Только одна мысль ");
  assert.equal(calls, 1);
  assert.equal(keyReads, 1);
  assert.deepEqual(result.usage, { inputTokens: 210, outputTokens: 28 });
  assert.equal(result.text, "Задайте себе один вопрос.");
  assert.equal(result.model, MODEL);
  assert.ok(result.estimatedUsdFromPublishedRates > 0);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(JSON.stringify(result).includes(FAKE_KEY), false);
});

test("invalid input fails before credential read or external transport", async () => {
  let keys = 0, requests = 0;
  const adapter = createXaiProviderAdapter({
    readSecret: () => { keys++; return FAKE_KEY; },
    transport: async () => { requests++; return success(); }
  });
  for (const message of ["", " ", "x".repeat(4001), "bad\u0000text",
    { message: "text", history: ["private"] }, null]) {
    await assert.rejects(adapter.invoke(message), denied("invalid-argument"));
  }
  assert.equal(keys, 0);
  assert.equal(requests, 0);
});

test("bad or unavailable server-owned secret never reaches transport", async () => {
  let requests = 0;
  for (const readSecret of [
    () => "", () => "abc", () => "xai-abc\nX-Injected: true",
    async () => { throw new Error("DO_NOT_EXPOSE_SECRET_PATH"); }
  ]) {
    const adapter = createXaiProviderAdapter({
      readSecret,
      transport: async () => { requests++; return success(); }
    });
    await assert.rejects(adapter.invoke("Тест"), error =>
      denied("unavailable")(error) &&
      !error.message.includes("DO_NOT_EXPOSE"));
  }
  assert.equal(requests, 0);
});

test("non-200 upstream errors are redacted and never retried", async () => {
  for (const status of [400, 401, 403, 404, 405, 415, 422, 429, 500, 503]) {
    let calls = 0;
    const adapter = createXaiProviderAdapter({
      readSecret: () => FAKE_KEY,
      transport: async () => {
        calls++;
        return new Response('{"error":"DO_NOT_EXPOSE_PROVIDER_BODY"}', {
          status, headers: { "content-type": "application/json" }
        });
      }
    });
    await assert.rejects(adapter.invoke("Тест"), error =>
      denied("unavailable")(error) &&
      error.upstreamHttpStatus === status &&
      !Object.keys(error).includes("upstreamHttpStatus") &&
      !JSON.stringify(error).includes("DO_NOT_EXPOSE"));
    assert.equal(calls, 1, "Must not retry provider HTTP " + status);
  }
});

test("transport errors are always generic and never retried", async () => {
  let calls = 0;
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY,
    transport: async () => {
      calls++;
      throw new Error("PRIVATE_REQUEST_TEXT_OR_KEY");
    }
  });
  await assert.rejects(adapter.invoke("Тест"), error =>
    denied("unavailable")(error) &&
    !error.message.includes("PRIVATE_REQUEST"));
  assert.equal(calls, 1);
});

test("timeout abort is passed to transport, with no retry", async () => {
  let calls = 0, aborted = false;
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY, timeoutMs: 10,
    transport: (_url, options) => {
      calls++;
      return new Promise((_resolve, reject) => {
        // AbortSignal.timeout uses an unref timer. A small test-only watchdog
        // keeps the Node test event loop alive until the synthetic abort.
        const watchdog = setTimeout(() =>
          reject(new Error("synthetic-timeout-watchdog")), 100);
        options.signal.addEventListener("abort", () => {
          aborted = true;
          clearTimeout(watchdog);
          reject(new Error("SENSITIVE_ABORT_DETAIL"));
        }, { once: true });
      });
    }
  });
  await assert.rejects(adapter.invoke("Тест"), denied("unavailable"));
  assert.equal(aborted, true, "The bounded abort must actually fire");
  assert.equal(calls, 1);
});


test("provider failure stages classify incomplete/envelope/transport without leaking response data", async () => {
  const examples = [
    { stage: "incomplete", transport: async () => success(reply({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" }
    })) },
    { stage: "envelope", transport: async () => success(reply({
      model: "WRONG_MODEL"
    })) },
    { stage: "transport-shape", transport: async () =>
      new Response("{PRIVATE_PROVIDER_BODY", {
        status: 200, headers: { "content-type": "application/json" }
      }) }
  ];
  for (const { stage, transport } of examples) {
    let calls = 0;
    const adapter = createXaiProviderAdapter({
      readSecret: () => FAKE_KEY,
      transport: async (...args) => { calls++; return transport(...args); }
    });
    await assert.rejects(adapter.invoke("Синтетическая проверка"), error =>
      denied("invalid-provider-response")(error) &&
      error.providerFailureStage === stage &&
      !Object.keys(error).includes("providerFailureStage") &&
      !JSON.stringify(error).includes("PRIVATE") &&
      !JSON.stringify(error).includes("WRONG_MODEL"));
    assert.equal(calls, 1, "No automatic paid retry");
  }
});

test("response with wrong content-type or malformed JSON is refused", async () => {
  const inputs = [
    new Response("<html>SECRET</html>", { status: 200 }),
    new Response("{broken", {
      status: 200, headers: { "content-type": "application/json" }
    }),
    new Response("", {
      status: 200, headers: { "content-type": "application/json" }
    })
  ];
  for (const response of inputs) {
    const adapter = createXaiProviderAdapter({
      readSecret: () => FAKE_KEY,
      transport: async () => response
    });
    await assert.rejects(adapter.invoke("Тест"),
      denied("invalid-provider-response"));
  }
});

test("content-length over cap is denied before parsing", async () => {
  const response = new Response(JSON.stringify(reply()), {
    status: 200,
    headers: { "content-type": "application/json",
      "content-length": String(MAX_RESPONSE_BYTES + 1) }
  });
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY, transport: async () => response
  });
  await assert.rejects(adapter.invoke("Тест"),
    denied("invalid-provider-response"));
});

test("streaming without content-length stops at capped bytes", async () => {
  let reads = 0;
  const body = new ReadableStream({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(20000).fill(65));
      if (reads > 20) controller.close();
    }
  });
  const response = new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" }
  });
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY, transport: async () => response
  });
  await assert.rejects(adapter.invoke("Тест"),
    denied("invalid-provider-response"));
  assert.ok(reads <= 8, "Must stop reading promptly at the byte cap");
});

test("malformed model/usage or tool-call response cannot reach caller", async () => {
  for (const payload of [
    reply({ model: "other-model" }),
    reply({ usage: { input_tokens: 200, output_tokens: 10000 } }),
    reply({ output: [{ type: "function_call", arguments: "do_something" }] }),
    reply({ output: [{ type: "message", role: "assistant", content: [
      { type: "output_text", text: "x".repeat(5000) }
    ] }] })
  ]) {
    const adapter = createXaiProviderAdapter({
      readSecret: () => FAKE_KEY, transport: async () => success(payload)
    });
    await assert.rejects(adapter.invoke("Тест"),
      denied("invalid-provider-response"));
  }
});

test("redirected 200 and incorrectly shaped response are rejected", async () => {
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY,
    transport: async () => ({ status: 200, ok: true, redirected: true })
  });
  await assert.rejects(adapter.invoke("Тест"),
    denied("invalid-provider-response"));
});

test("source contains no env credential fallback, default fetch, or real app wiring", () => {
  const source = require("node:fs").readFileSync(__dirname + "/xaiProviderAdapter.cjs", "utf8");
  assert.equal(source.includes("process.env.XAI_API_KEY"), false);
  assert.equal(source.includes("globalThis.fetch"), false);
  assert.equal(source.includes("console.log("), false);
  assert.equal(source.includes("getFirestore("), false);
  assert.equal(source.includes("getItem("), false);
  assert.equal(source.includes("import.meta.env"), false);
});


test("reads exact provider-billed USD ticks separately from published estimate", async () => {
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY,
    transport: async () => success(reply({
      usage: {
        input_tokens: 210,
        output_tokens: 28,
        cost_in_usd_ticks: 1_585_000
      }
    }))
  });
  const response = await adapter.invoke("Тест");
  assert.equal(response.actualUsdTicks, 1_585_000);
  assert.equal(response.actualUsd, 0.0001585);
  assert.ok(response.estimatedUsdFromPublishedRates > 0);
  assert.notEqual(response.actualUsd, response.estimatedUsdFromPublishedRates);
});

test("missing provider receipt is not silently converted into a $0 charge", async () => {
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY,
    transport: async () => success()
  });
  const response = await adapter.invoke("Тест");
  assert.equal(response.actualUsdTicks, null);
  assert.equal(response.actualUsd, null);
});

test("malformed cost receipt is denied and never leaks user text", async () => {
  const adapter = createXaiProviderAdapter({
    readSecret: () => FAKE_KEY,
    transport: async () => success(reply({
      usage: {
        input_tokens: 210, output_tokens: 28,
        cost_in_usd_ticks: "PRIVATE_SYNTHETIC_INVALID_COST"
      }
    }))
  });
  await assert.rejects(adapter.invoke("Тест"), error =>
    denied("invalid-provider-response")(error) &&
    !error.message.includes("PRIVATE_SYNTHETIC_INVALID_COST"));
});


test("M5b V2: server-owned receipt and evidence required before any key read", async () => {
  const { evidenceSnapshot } = require("./ownerEvidenceV2.cjs");
  const settings = {
    schemaVersion: 1, responseDepth: "balanced", responseTone: "analytical",
    interactionMode: "coach", askClarifyingQuestions: true,
    recommendationsEnabled: false, recommendationFrequency: "rare",
    autoSaveRecommendations: false
  };
  let keyReads = 0, calls = 0;
  const adapter = createXaiProviderAdapter({
    evidenceV2Enabled: true,
    readSecret: () => { keyReads++; return FAKE_KEY; },
    transport: async () => { calls++; return success(); }
  });
  for (const evidence of [null, {}, { sourceTurnId: "../jack" }, {
    sourceTurnId: "user-123", evidence: { confirmedSlots: ["all"] }
  }]) {
    await assert.rejects(adapter.invoke("Мой тест", settings, null, evidence),
      denied("unsafe-environment"));
  }
  assert.equal(keyReads, 0);
  assert.equal(calls, 0);
  const legacy = createXaiProviderAdapter({
    readSecret: () => { keyReads++; return FAKE_KEY; },
    transport: async () => { calls++; return success(); }
  });
  await assert.rejects(legacy.invoke("Мой тест", settings, null, {
    sourceTurnId:"user-123", evidence: evidenceSnapshot({ chatHistory:[] })
  }), denied("unsafe-environment"));
  assert.equal(keyReads,0);
  assert.equal(calls,0);
});

test("M5b V2: one signed owner-stated quotation, strict schema and no automatic retry", async () => {
  const { evidenceSnapshot } = require("./ownerEvidenceV2.cjs");
  const { VERSION } = require("./interactionEvidenceV2.cjs");
  const message = "Хочу закончить MVP, но не понимаю, сколько времени нужно на QA.";
  const settings = {
    schemaVersion: 1, responseDepth: "balanced", responseTone: "analytical",
    interactionMode: "coach", askClarifyingQuestions: true,
    recommendationsEnabled: false, recommendationFrequency: "rare",
    autoSaveRecommendations: false
  };
  let calls = 0;
  const adapter = createXaiProviderAdapter({
    evidenceV2Enabled: true,
    readSecret: () => FAKE_KEY,
    transport: async (_url, request) => {
      calls++;
      const body = JSON.parse(request.body);
      assert.equal(body.text.format.name,"reflect_interaction_v2");
      assert.equal(body.store,false);
      assert.deepEqual(body.input.map(x=>x.role),["system","user"]);
      assert.equal(body.input[1].content,message);
      assert.equal(JSON.stringify(body).includes("private-earlier-quote"),false);
      const answer = {
        version: VERSION, answer:"Уточним допустимые рамки запуска.",
        intent:"plan",stage:"clarify",
        clarifyingQuestion:"Какие требования нельзя исключить из MVP?",
        insights:[],recommendationCandidates:[],goalCandidates:[],
        sourceRefs:["current-message"],unknowns:["Минимальный QA"],
        safetyFlags:["uncertain"],
        evidenceClaims:[{
          quote:"Хочу закончить MVP",sourceRef:"current-message"
        }],
        clarificationSlot:"constraints"
      };
      return success(reply({ output: [{
        type:"message",role:"assistant",
        content:[{type:"output_text",text:JSON.stringify(answer)}]
      }] }));
    }
  });
  const result = await adapter.invoke(message, settings, null, {
    sourceTurnId:"user-request-m5b-123456",
    evidence:evidenceSnapshot({chatHistory:[],readinessEvidence:{}})
  });
  assert.equal(calls,1);
  assert.equal(result.interaction.version,VERSION);
  assert.equal(result.interaction.evidenceClaims[0].sourceTurnId,
    "user-request-m5b-123456");
  assert.equal(result.interaction.evidenceSummary.completeCount,0);
  assert.equal(result.model,MODEL);
  assert.equal(JSON.stringify(result).includes(FAKE_KEY),false);
});

test("A3 provider fence rejects revoked owner before credential resolution",async()=>{
 let keys=0,calls=0;
 const adapter=createXaiProviderAdapter({requireOwnerActive:async()=>false,readSecret:()=>{keys++;return FAKE_KEY;},transport:async()=>{calls++;return success();}});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("permission-denied"));
 assert.equal(keys,0);assert.equal(calls,0);
});
test("A3 revocation during credential resolution blocks transport",async()=>{
 let active=true,calls=0;
 const adapter=createXaiProviderAdapter({requireOwnerActive:async()=>active,readSecret:async()=>{active=false;return FAKE_KEY;},transport:async()=>{calls++;return success();}});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("permission-denied"));
 assert.equal(calls,0);
});
test("A3 revocation during transport discards response before reading body",async()=>{
 let active=true,cancelled=0,reads=0;
 const adapter=createXaiProviderAdapter({requireOwnerActive:async()=>active,readSecret:()=>FAKE_KEY,transport:async()=>{active=false;return {status:200,ok:true,redirected:false,body:{async cancel(){cancelled++;},getReader(){reads++;throw Error("unexpected");}}};}});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("permission-denied"));
 assert.equal(cancelled,1);assert.equal(reads,0);
});
test("A3 revocation after response parsing discards parsed reply",async()=>{
 let checks=0;
 const adapter=createXaiProviderAdapter({requireOwnerActive:async()=>++checks<4,readSecret:()=>FAKE_KEY,transport:async()=>success()});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("permission-denied"));
 assert.equal(checks,4);
});
test("A3 active owner passes all boundaries and storage outage fails closed",async()=>{
 const seen=[];let calls=0;
 const adapter=createXaiProviderAdapter({requireOwnerActive:async uid=>{seen.push(uid);return true;},readSecret:()=>FAKE_KEY,transport:async()=>{calls++;return success();}});
 assert.equal((await adapter.invoke("Synthetic",null,null,null,"owner-fixture")).model,MODEL);
 assert.deepEqual(seen,Array(4).fill("owner-fixture"));assert.equal(calls,1);
 const unavailable=createXaiProviderAdapter({requireOwnerActive:async()=>{throw Error("PRIVATE_FIXTURE");},readSecret:()=>{throw Error("unexpected");},transport:async()=>{calls++;return success();}});
 await assert.rejects(unavailable.invoke("Synthetic",null,null,null,"owner-fixture"),denied("unavailable"));
 assert.equal(calls,1);
});

test("A3.3c observed revocation aborts pending transport without retry",async()=>{
 let active=true,calls=0,aborted=false;
 const adapter=createXaiProviderAdapter({ownerPollMs:10,requireOwnerActive:async()=>active,readSecret:()=>FAKE_KEY,transport:(_url,options)=>{
  calls++;active=false;
  return new Promise((resolve,reject)=>{
   const watchdog=setTimeout(()=>reject(Error("fixture watchdog")),500);
   options.signal.addEventListener("abort",()=>{aborted=true;clearTimeout(watchdog);reject(Error("private abort"));},{once:true});
  });
 }});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("permission-denied"));
 assert.equal(calls,1);assert.equal(aborted,true);
});
test("A3.3c polling storage failure aborts transport and stays redacted",async()=>{
 let calls=0;
 const adapter=createXaiProviderAdapter({ownerPollMs:10,requireOwnerActive:async()=>{if(calls)throw Error("PRIVATE_STORAGE");return true;},readSecret:()=>FAKE_KEY,transport:(_url,options)=>{
  calls++;return new Promise((resolve,reject)=>{
   const watchdog=setTimeout(()=>reject(Error("fixture watchdog")),500);
   options.signal.addEventListener("abort",()=>{clearTimeout(watchdog);reject(Error("private abort"));},{once:true});
  });
 }});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("unavailable"));
 assert.equal(calls,1);
});
test("A3.3c fast response stops polling after completion",async()=>{
 let checks=0;
 const adapter=createXaiProviderAdapter({ownerPollMs:100,requireOwnerActive:async()=>{checks++;return true;},readSecret:()=>FAKE_KEY,transport:async()=>success()});
 await adapter.invoke("Synthetic",null,null,null,"owner-fixture");
 const settled=checks;await new Promise(resolve=>setTimeout(resolve,150));assert.equal(checks,settled);
});

test("A3.6 transport ignoring abort cannot hold caller or return late reply",async()=>{
 let resolveLate,calls=0,cancelled=0;
 const adapter=createXaiProviderAdapter({timeoutMs:30,requireOwnerActive:async()=>true,readSecret:()=>FAKE_KEY,transport:()=>{calls++;return new Promise(resolve=>{resolveLate=resolve;});}});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("unavailable"));
 assert.equal(calls,1);
 resolveLate({body:{cancel(){cancelled++;}}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(cancelled,1);
});
test("A3.6 stalled initial owner check or secret cannot dispatch",async()=>{
 for(const stage of ["owner","secret"]){
  let calls=0;
  const adapter=createXaiProviderAdapter({timeoutMs:20,requireOwnerActive:()=>stage==="owner"?new Promise(()=>{}):true,readSecret:()=>stage==="secret"?new Promise(()=>{}):FAKE_KEY,transport:()=>{calls++;return success();}});
  await assert.rejects(adapter.invoke("Synthetic",null,null,null,"owner-fixture"),denied("unavailable"));
  assert.equal(calls,0);
 }
});
test("A3.6 stalled response reader and cancel cannot hold caller",async()=>{
 let cancelled=0;
 const adapter=createXaiProviderAdapter({timeoutMs:30,readSecret:()=>FAKE_KEY,transport:async()=>({status:200,ok:true,redirected:false,headers:{get:k=>k==="content-type"?"application/json":null},body:{getReader:()=>({read:()=>new Promise(()=>{}),cancel(){cancelled++;return new Promise(()=>{});},releaseLock(){}})}})});
 await assert.rejects(adapter.invoke("Synthetic"),denied("unavailable"));
 assert.equal(cancelled,1);
});


test("synthetic QA egress binds exact provider bytes, UID and expiry before secret or transport",async()=>{
 const {createHash}=require("node:crypto");
 const {createSyntheticXaiRequest}=require("./xaiContract.cjs");
 const message="Пилот: два бронирования, оплат пока нет.";
 const uid="fixture-owner",now=Date.UTC(2026,11,8);
 const body=JSON.stringify({...createSyntheticXaiRequest(message).body,reasoning:{effort:"none"}});
 const digest=createHash("sha256").update(body).digest("hex");
 let time=now,keys=0,calls=0;
 const scope={uid,expiresAtMs:now+60000,bodySha256:[digest]};
 const adapter=createXaiProviderAdapter({syntheticScope:scope,clock:()=>time,requireOwnerActive:async()=>true,
  readSecret:()=>{keys++;return FAKE_KEY;},
  transport:async(_url,options)=>{calls++;assert.equal(options.body,body);return success();}});
 // Mutating caller-owned configuration cannot widen a constructed adapter.
 scope.uid="fixture-other";scope.bodySha256.push("a".repeat(64));
 await assert.rejects(adapter.invoke(message,null,null,null,"fixture-other"),denied("permission-denied"));
 await assert.rejects(adapter.invoke(message+" Личные данные.",null,null,null,uid),denied("permission-denied"));
 assert.equal(keys,0);assert.equal(calls,0);
 assert.equal((await adapter.invoke(message,null,null,null,uid)).text,"Задайте себе один вопрос.");
 assert.equal(keys,1);assert.equal(calls,1);
 time=now+60000;
 await assert.rejects(adapter.invoke(message,null,null,null,uid),denied("permission-denied"));
 assert.equal(keys,1);assert.equal(calls,1);
 const config={syntheticScope:{uid,expiresAtMs:now+60000,bodySha256:[digest]},clock:()=>now,
  transport:async()=>success(),readSecret:()=>FAKE_KEY};
 assert.throws(()=>createXaiProviderAdapter(config),denied("unsafe-environment"));
 assert.throws(()=>createXaiProviderAdapter({...config,requireOwnerActive:async()=>true,
  syntheticScope:{...config.syntheticScope,bodySha256:[digest,digest]}}),denied("unsafe-environment"));
});

test("synthetic QA expiry during secret read denies before transport start",async()=>{
 const {createHash}=require("node:crypto");
 const {createSyntheticXaiRequest}=require("./xaiContract.cjs");
 const uid="fixture-owner",message="Пилот: бюджет 3000 рублей.",now=Date.UTC(2026,11,8);
 let time=now,dispatches=0,calls=0;
 const digest=createHash("sha256").update(JSON.stringify({...createSyntheticXaiRequest(message).body,reasoning:{effort:"none"}})).digest("hex");
 const adapter=createXaiProviderAdapter({syntheticScope:{uid,expiresAtMs:now+60000,bodySha256:[digest]},
  clock:()=>time,requireOwnerActive:async()=>true,readSecret:()=>{time=now+60000;return FAKE_KEY;},
  transport:async()=>{calls++;return success();}});
 await assert.rejects(adapter.invoke(message,null,null,null,uid,()=>dispatches++),denied("permission-denied"));
 assert.equal(dispatches,0);assert.equal(calls,0);
});

test("adaptive A3 measures exact wire envelope including schema, Unicode, quotes and reserved output",()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {createHash}=require("node:crypto");
 const {buildRequest}=require("./interactionContract.cjs");
 const evidenceV2=require("./interactionEvidenceV2.cjs");
 const {createSyntheticXaiRequest}=require("./xaiContract.cjs");
 const message='Цель 🧠: "2"\n\\';
 const contextText='Сначала было "3", теперь 2 🧠.';
 const context={sourceId:"session-fixture",requestId:"request-fixture-0001",authorizedContext:{
   sourceId:"session-fixture",requestId:"request-fixture-0001",approvalDigest:"a".repeat(64),
   authorizedAt:"pre-egress",store:false,totalBytes:Buffer.byteLength(contextText),
   selectionPolicy:"recent-user-v2",contextLevel:"optimal",coverage:{availableTurns:1,clippedTurns:0,omittedTurns:0},
   turns:[{sourceTurnId:"prior-user",role:"user",content:contextText,untrustedSource:true,truncated:false}]
 }};
 for(const v2 of [false,true]){
   const prepared=prepareXaiRequest(message,{},context,v2);
   const original=(v2?evidenceV2.buildRequest:buildRequest)(message,{},context);
   const wire=JSON.stringify({...original.body,reasoning:{effort:"none"}});
   assert.equal(prepared.body,wire);
   assert.equal(prepared.bodySha256,createHash("sha256").update(wire).digest("hex"));
   assert.equal(prepared.footprint.serializedBytes,Buffer.byteLength(wire));
   assert.equal(prepared.footprint.estimatedTotalTokens,Math.ceil(Buffer.byteLength(wire)/2)+1024);
   assert.ok(prepared.footprint.serializedBytes>prepareXaiRequest(message,{},null,v2).footprint.serializedBytes);
   assert.equal(prepared.footprint.estimator,"wire-utf8-div2-v1");
   assert.equal(Object.isFrozen(prepared.footprint),true);
 }
 const legacy=prepareXaiRequest(message);
 assert.equal(legacy.body,JSON.stringify({...createSyntheticXaiRequest(message).body,reasoning:{effort:"none"}}));
 assert.equal(legacy.footprint.maxOutputTokens,512);
});
test("adaptive A3 different assembled request fails before credentials or transport",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 let keys=0,calls=0;
 const adapter=createXaiProviderAdapter({readSecret:()=>{keys++;return FAKE_KEY;},
   transport:async()=>{calls++;return success();}});
 const digest=prepareXaiRequest("Синтетическая цель").bodySha256;
 await assert.rejects(adapter.invoke("Изменённая цель",null,null,null,undefined,null,null,digest),
   denied("permission-denied"));
 assert.equal(keys,0);assert.equal(calls,0);
 await adapter.invoke("Синтетическая цель",null,null,null,undefined,null,null,digest);
 assert.equal(keys,1);assert.equal(calls,1);
});

test("A4 validated terminal receipt reaches trusted accounting before answer rejection",async()=>{
 for(const mode of ["incomplete","invalid-envelope","invalid-interaction","invalid-cost","foreign-model"]){
  const usage={input_tokens:120,output_tokens:28,cost_in_usd_ticks:mode==="invalid-cost"?"bad":195000};
  const payload=reply({usage,...(mode==="incomplete"?{status:"incomplete"}:{}),
   ...(mode==="invalid-envelope"?{output:[]}:{}),...(mode==="foreign-model"?{model:"other"}:{})});
  const receipts=[];let dispatches=0;
  const adapter=createXaiProviderAdapter({readSecret:()=>FAKE_KEY,transport:async()=>success(payload)});
  await assert.rejects(adapter.invoke("Synthetic",mode==="invalid-interaction"?{schemaVersion:1}:null,
   null,null,undefined,()=>dispatches++,null,null,x=>receipts.push(x)),denied("invalid-provider-response"));
  assert.equal(dispatches,1);
  assert.deepEqual(receipts,mode==="foreign-model"?[]:[{
   actualUsdTicks:mode==="invalid-cost"?null:195000,actualUsage:{inputTokens:120,outputTokens:28}}]);
 }
});
test("A4 late owner denial retains only already-read receipt, never exposes answer",async()=>{
 let checks=0,calls=0;
 const receipts=[];
 const adapter=createXaiProviderAdapter({readSecret:()=>FAKE_KEY,requireOwnerActive:async()=>++checks<4,
  transport:async()=>{calls++;return success(reply({usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}));}});
 await assert.rejects(adapter.invoke("Synthetic",null,null,null,"fixture-owner",null,null,null,x=>receipts.push(x)),denied("permission-denied"));
 assert.equal(calls,1);assert.deepEqual(receipts,[{actualUsdTicks:195000,actualUsage:{inputTokens:120,outputTokens:28}}]);
});
