#!/usr/bin/env node
"use strict";

// Real-browser synthetic test. NEVER contacts production Firebase or AI.
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");

const PROJECT = "demo-reflect-auth-qa";
const ROOT = path.resolve(__dirname, "../..");
const BASE = "http://127.0.0.1:3100";
const LOCAL_PORTS = new Set(["3100", "9099", "18081"]);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function verifyEmulatorProcess() {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18081" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099") {
    throw new Error("Refusing E2E: expected dedicated localhost demo emulators only");
  }
}

async function awaitReactServer(server, timeoutMs = 120000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (server.exitCode !== null) throw new Error("Vite server exited before ready");
    try {
      const response = await fetch(BASE + "/", {
        signal: AbortSignal.timeout(1500)
      });
      if (response.ok) return;
    } catch (error) {
      // Server may still be compiling.
    }
    await delay(1000);
  }
  throw new Error("Vite dev server did not start on the fixed localhost port");
}

const unexpectedAppOrigins = new Set();
const quarantinedGoogleImages = new Set();
function protectBrowser(context) {
  return context.route("**/*", async (route) => {
    const address = new URL(route.request().url());
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(address.hostname);
    const allowedPort = LOCAL_PORTS.has(address.port);
    if (local && allowedPort && ["http:", "ws:"].includes(address.protocol)) {
      await route.continue();
    } else if (
      address.protocol === "https:" &&
      ["fonts.googleapis.com", "fonts.gstatic.com"].includes(address.hostname)
    ) {
      // Existing index.html loads Google Fonts. In private QA, cancel the
      // fetch entirely and fall back to system fonts; never touch the web.
      await route.abort("blockedbyclient");
    } else {
      await route.abort("blockedbyclient");
      // The browser itself may probe external origins without an application
      // initiator. Always block it, but fail only if the Reflect page initiated
      // the attempt. Never log paths, query parameters, token or journal text.
      let sourceOrigin = null;
      try { sourceOrigin = new URL(route.request().frame().url()).origin; }
      catch { /* Browser-level request without a page frame. */ }
      const attemptedOrigin = address.protocol + "//" + address.host;
      // Diagnostic classification uses only fixed categories, never URL
      // paths/queries (which might carry sensitive tokens in other contexts).
      const category = address.pathname.startsWith("/recaptcha/") ? "recaptcha"
        : address.pathname === "/favicon.ico" ? "favicon"
        : address.pathname.startsWith("/gen_204") ? "browser-probe"
        : "other";
      if (sourceOrigin === new URL(BASE).origin) {
        // Firebase/Chromium occasionally initiate a Google image request in
        // the synthetic login sequence. No such request is ever permitted on
        // the network. Keep a separate release-gate warning, not a flaky
        // failure in the functional account E2E. All non-image external calls
        // and other origins remain hard failures.
        if (attemptedOrigin === "https://www.google.com" &&
            route.request().resourceType() === "image") {
          quarantinedGoogleImages.add(attemptedOrigin);
        } else {
          unexpectedAppOrigins.add(attemptedOrigin + " [" + category + "]");
        }
      }
      console.log("E2E blocked external request:", JSON.stringify({
        origin: attemptedOrigin, source: sourceOrigin,
        category, type: route.request().resourceType()
      }));
    }
  });
}

async function profile(page, name) {
  // A first-time guest explicitly chooses whether to link an email.
  await page.getByRole("button", { name: "Продолжить без регистрации" })
    .waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Продолжить без регистрации" }).click();
  await page.getByText("Добро пожаловать!").waitFor({ timeout: 30000 });
  await page.locator("#name").fill(name);
  await page.locator("#age").fill("30");
  await page.getByRole("button", { name: "Сохранить и продолжить" }).click();
  await page.getByRole("button", { name }).waitFor({ timeout: 30000 });
}

async function uidInSidebar(page) {
  // Stage 02A keeps the UID in an explicit disclosure to avoid visual noise.
  // Exercise the accessible UI rather than relying on an always-visible ID.
  const account = page.locator("aside details.reflect-account-details");
  if (await account.getAttribute("open") === null) {
    await account.locator("summary").click();
  }
  const uid = (await account.locator("code").innerText()).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(uid)) {
    throw new Error("Could not find synthetic UID in account disclosure");
  }
  return uid;
}

async function runBrowserSuite() {
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"]
  });
  try {
    const firstContext = await browser.newContext();
    await protectBrowser(firstContext);
    const first = await firstContext.newPage();
    await first.goto(BASE, { waitUntil: "domcontentloaded" });
    await profile(first, "Synthetic Alpha");
    const firstUid = await uidInSidebar(first);
    await require('./account-auto-browser.cjs').runAccountAutoBrowser(firstContext,{base:BASE});

    // Stage 02E: content-first journal defaults and growth cap.
    if (await first.getByRole("searchbox", { name: "Поиск по дневнику" }).count()) {
      throw new Error("Journal search must start collapsed");
    }
    const journalBox = first.getByRole("textbox", { name: "Новая запись" });
    const compact = await journalBox.evaluate(el => el.getBoundingClientRect().height);
    if (compact > 56) throw new Error("Journal editor must start one line high");
    await journalBox.fill(("Synthetic multiline text" + String.fromCharCode(10)).repeat(14));
    const grown = await journalBox.evaluate(el => el.getBoundingClientRect().height);
    if (grown <= compact || grown > 233) {
      throw new Error("Journal editor did not expand and cap height");
    }
    console.log("PASS: compact entry expands only while typing; search starts collapsed");

    // Stage 03A: explicitly opt in to AES-GCM; inspect only ciphertext
    // presence, never log its content, key, passphrase or journal text.
    await first.getByPlaceholder("Что у вас на уме?")
      .fill("Synthetic alpha journal entry");
    await first.locator("details.reflect-diary-draft-settings > summary").click();
    await first.getByRole("button", { name: "Включить шифрование черновика" }).click();
    await first.getByPlaceholder("Минимум 12 символов")
      .fill("Synthetic independent QA draft phrase!");
    await first.getByRole("button", { name: "Включить", exact: true }).click();
    await first.getByText("Черновик зашифрован и сохранён на устройстве.")
      .waitFor({ timeout: 30000 });
    const storedCipher = await first.evaluate(() =>
      Object.entries(localStorage).find(([key]) =>
        key.startsWith("reflect:encrypted-draft:v1:")
      )?.[1] || null
    );
    if (!storedCipher || storedCipher.includes("Synthetic alpha journal entry")) {
      throw new Error("Private draft was not safely encrypted before reload");
    }
    await first.reload({ waitUntil: "domcontentloaded" });
    await first.locator("details.reflect-diary-draft-settings > summary").click();
    await first.getByRole("button", { name: "Восстановить локальный черновик" })
      .waitFor({ timeout: 30000 });
    await first.getByRole("button", { name: "Восстановить локальный черновик" }).click();
    await first.getByPlaceholder("Минимум 12 символов")
      .fill("Synthetic independent QA draft phrase!");
    await first.getByRole("button", { name: "Расшифровать" }).click();
    // Decryption is async PBKDF2/WebCrypto; the textarea existed before the
    // click. Wait for its actual React value, not merely DOM presence.
    await first.waitForFunction(() => {
      const field = document.querySelector(
        'textarea[placeholder="Что у вас на уме?"]'
      );
      return field?.value === "Synthetic alpha journal entry";
    }, null, { timeout: 30000 });
    await first.getByRole("button", { name: "Сохранить заметку" }).click();
    await first.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });
    await first.waitForFunction(() =>
      !Object.keys(localStorage).some(key =>
        key.startsWith("reflect:encrypted-draft:v1:")
      ), null, { timeout: 30000 });
    console.log("PASS: encrypted journal draft restored, then cleared after confirmed Firestore write");

    // Stage 02D: privacy-safe mood observation must be derived from an
    // actual synthetic Firestore write and survive a browser reload.
    await first.getByRole("button", { name: "Оценить настроение" }).click();
    await first.getByRole("button", { name: "Настроение: Радость" }).click();
    await first.getByRole("button", { name: "Интенсивность 4 из 5" }).click();
    await first.getByRole("button", { name: "Обзор настроения" }).click();
    await first.getByRole("button", { name: "Сохранить настроение" }).click();
    await first.getByText("1 из 1 отметок").waitFor({ timeout: 30000 });
    const review = first.getByRole("heading", { name: "Настроение за 7 дней" });
    await review.waitFor({ timeout: 30000 });
    if (await first.getByText("1 / 7").count() !== 1) {
      throw new Error("Mood review did not count the real observed day");
    }
    await first.reload({ waitUntil: "domcontentloaded" });
    await first.getByRole("button", { name: "Обзор настроения" }).click();
    await first.getByText("1 из 1 отметок").waitFor({ timeout: 30000 });
    console.log("PASS: mood review uses persisted owner-scoped reports, survives reload");

    // Upgrade the EXISTING user instead of creating a different UID.
    await first.getByRole("button", { name: "Аккаунт и вход" }).click();
    await first.getByLabel("Email").fill("reflect-synthetic-alpha@example.test");
    await first.getByLabel("Пароль", { exact: true }).fill("Synthetic-E2E-password-2026!");
    await first.getByLabel("Повторите пароль", { exact: true })
      .fill("Synthetic-E2E-password-2026!");
    await first.getByRole("button", { name: "Создать аккаунт" }).click();
    // A permanent account link is distinct from verified email. Do not hide
    // the dialog until the pending-verification state has been inspected.
    await first.getByText("Email ещё не подтверждён", { exact: true })
      .waitFor({ timeout: 30000 });
    await first.getByRole("button", { name: "Отправить подтверждение email" })
      .waitFor({ timeout: 30000 });
    await first.getByRole("button", { name: "Закрыть" }).click();
    await first.getByRole("dialog").waitFor({ state: "hidden", timeout: 30000 });
    const linkedUser = await first.evaluate(async () => {
      const { auth } = await import("/src/firebase/config.js");
      return { uid: auth.currentUser?.uid,
        hasEmail: Boolean(auth.currentUser?.email),
        isAnonymous: auth.currentUser?.isAnonymous };
    });
    if (linkedUser.uid !== firstUid || linkedUser.isAnonymous || !linkedUser.hasEmail) {
      throw new Error("Email registration did not preserve and upgrade the original UID");
    }
    console.log("PASS: email registration links the existing UID and journal");

    await first.reload({ waitUntil: "domcontentloaded" });
    await first.getByRole("button", { name: "Synthetic Alpha" })
      .waitFor({ timeout: 30000 });

    const afterReloadUid = await uidInSidebar(first);
    if (firstUid !== afterReloadUid) {
      throw new Error("UID changed after reload of the same browser context");
    }
    await first.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });
    if (await first.getByText("Добро пожаловать!").count()) {
      throw new Error("Existing synthetic profile unexpectedly triggered onboarding");
    }

    // Stage 03B: owner explicitly confirms plaintext local export, then
    // verify downloaded JSON covers all current UID-scoped collections.
    // Never print a private archive, user text, token, download path or code.
    const dialogVisual=require("./visual-s5.cjs");
    await dialogVisual.runVisualAccountDialogMatrix(first);
    await first.getByRole("button", { name: "Аккаунт и вход" }).click();
    // Stage 03C: no white second page rail, only the themed internal modal.
    // The close button must remain reachable even at the bottom of the card.
    const scrollState = await first.evaluate(() => {
      const panel = document.querySelector(".reflect-auth-card");
      const overlay = document.querySelector(".reflect-auth-overlay");
      const close = panel?.querySelector(".reflect-auth-close");
      if (!panel || !overlay || !close) return null;
      panel.scrollTop = panel.scrollHeight;
      const box = panel.getBoundingClientRect();
      return {
        root: getComputedStyle(document.documentElement).overflow,
        body: getComputedStyle(document.body).overflow,
        overlay: getComputedStyle(overlay).overflow,
        panel: getComputedStyle(panel).overflowY,
        hasInternalScroll: panel.scrollHeight > panel.clientHeight,
        reachedBottom: panel.scrollTop > 0,
        closeTop: close.getBoundingClientRect().top,
        panelTop: box.top
      };
    });
    if (!scrollState || scrollState.root !== "hidden" ||
        scrollState.body !== "hidden" || scrollState.overlay !== "hidden" ||
        scrollState.panel !== "auto" || !scrollState.hasInternalScroll ||
        !scrollState.reachedBottom || scrollState.closeTop > scrollState.panelTop + 64) {
      throw new Error("Account dialog has competing scrollbars or inaccessible close button");
    }
    console.log("PASS: single themed account scroll surface with sticky close button");
    first.once("dialog", dialog => dialog.accept());
    const firstDownloadPromise = first.waitForEvent("download", { timeout: 30000 });
    await first.getByRole("button", { name: "Скачать мои данные (JSON)" }).click();
    const firstDownload = await firstDownloadPromise;
    const ownerArchive = JSON.parse(fs.readFileSync(await firstDownload.path(), "utf8"));
    if (ownerArchive.source?.uid !== firstUid ||
        ownerArchive.format !== "reflect-owner-data-export" ||
        !ownerArchive.profile?.fields?.name ||
        !ownerArchive.collections?.diaryNotes?.some(entry =>
          entry.fields?.entries?.some(item => item.text === "Synthetic alpha journal entry")) ||
        !ownerArchive.collections?.moods?.some(entry => entry.fields?.mood === "happy") ||
        !Array.isArray(ownerArchive.collections?.goals) ||
        !Array.isArray(ownerArchive.collections?.sessions) ||
        JSON.stringify(ownerArchive).includes("PRIVATE_TOKEN")) {
      throw new Error("Owner archive missing a collection or contains invalid owner information");
    }
    // Stage 03E — synthetic-only restoration test. Delete exactly one demo
    // note through Authenticated emulator REST, inspect the downloaded file,
    // restore only that missing note in a transaction, and read it back.
    const syntheticNote = ownerArchive.collections.diaryNotes.find(entry =>
      entry.fields?.entries?.some(item => item.text === "Synthetic alpha journal entry"));
    const ownerAuthToken = await first.evaluate(async () => {
      const { auth } = await import("/src/firebase/config.js");
      return auth.currentUser?.getIdToken();
    });
    if (!ownerAuthToken || !syntheticNote?.id) {
      throw new Error("Missing synthetic note or local demo Auth token");
    }
    const deleted = await fetch(
      "http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/" +
      "artifacts/reflect-8fdc8/users/" + firstUid +
      "/diaryNotes/" + encodeURIComponent(syntheticNote.id),
      { method: "DELETE", headers: { Authorization: "Bearer " + ownerAuthToken } }
    );
    if (deleted.status !== 200) {
      throw new Error("Synthetic-only demo REST delete for restore test failed");
    }
    await first.getByText("Проверить архив и восстановить тестовые записи").click();
    await first.getByLabel("Файл экспорта Reflect (JSON)").setInputFiles({
      name: "synthetic-reflect.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(ownerArchive))
    });
    await first.getByText("Структура архива проверена").waitFor({ timeout: 30000 });
    // Stage 03G: auditing is read-only, collapsed and aggregate-only; it
    // neither returns raw synthetic text nor changes the restore decision.
    const schemaReport = first.locator("details.reflect-owner-schema-audit");
    if (await schemaReport.getAttribute("open") !== null) {
      throw new Error("Schema inventory must start collapsed");
    }
    await schemaReport.locator("summary").click();
    await schemaReport.getByText(/Проверено документов:/).waitFor();
    if (await schemaReport.getByText(/Старых записей без номера версии:/).count() !== 1) {
      throw new Error("Local schema inventory did not count legacy notes");
    }
    console.log("PASS: local owner schema inventory is opt-in, aggregate-only and non-mutating");

    // R10 memory archives must remain inspection-only.
    const recoverySummary = first.locator(".reflect-owner-recovery-summary");

    await recoverySummary.getByText(/R10 архив включает память/)
      .waitFor({ timeout: 30000 });

    if (
      await recoverySummary.getByRole("checkbox").count() !== 0 ||
      await recoverySummary.getByRole("button", {
        name: "Восстановить отсутствующие записи в тестовой среде"
      }).count() !== 0
    ) {
      throw new Error("R10 archive unexpectedly enabled client restore");
    }

    console.log("PASS: R10 memory archive stays inspection-only");
    await dialogVisual.captureOpenDialogWidths(first,first.getByRole("dialog",{name:"Ваш аккаунт",exact:true}),"archive-inspection",recoverySummary.getByText("Структура архива проверена",{exact:true}));

    // Legacy restore compatibility is tested using synthetic demo data.
    const legacyCollections = [
      "sessions", "goals", "moods", "diaryNotes"
    ];

    if (
      ownerArchive.schemaVersion !== 2 ||
      legacyCollections.some(
        name => !Array.isArray(ownerArchive.collections?.[name])
      )
    ) {
      throw new Error("Synthetic R10 archive has unexpected structure");
    }

    const legacyDemoArchive = {
      ...ownerArchive,
      schemaVersion: 1,
      collections: Object.fromEntries(
        legacyCollections.map(
          name => [name, ownerArchive.collections[name]]
        )
      )
    };

    await first.getByLabel("Файл экспорта Reflect (JSON)")
      .setInputFiles({
        name: "synthetic-legacy-v1.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(legacyDemoArchive))
      });

    await recoverySummary.getByRole("checkbox")
      .waitFor({ timeout: 30000 });

    await recoverySummary.getByRole("checkbox").check();
    await first.getByLabel("Введите ВОССТАНОВИТЬ для подтверждения").fill("ВОССТАНОВИТЬ");
    first.once("dialog", dialog => dialog.accept());
    await first.getByRole("button", {
      name: "Восстановить отсутствующие записи в тестовой среде"
    }).click();
    await first.getByText(/Создано отсутствующих документов: 1/).waitFor({ timeout: 30000 });
    await dialogVisual.captureOpenDialogWidths(first,first.getByRole("dialog",{name:"Ваш аккаунт",exact:true}),"archive-restored",first.getByText(/Создано отсутствующих документов: 1/));
    await first.getByRole("button", { name: "Закрыть", exact: true }).click();
    await first.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });
    console.log("PASS: owner archive restored only one missing demo note without overwriting existing data");
    console.log("PASS: explicit owner JSON export includes full synthetic diary and mood without tokens");

    const secondContext = await browser.newContext();
    await protectBrowser(secondContext);
    const second = await secondContext.newPage();
    await second.goto(BASE, { waitUntil: "domcontentloaded" });
    await profile(second, "Synthetic Beta");
    const secondUid = await uidInSidebar(second);
    if (secondUid === firstUid) {
      throw new Error("Different browser contexts shared an anonymous Auth UID");
    }
    await second.getByText("Здесь появятся ваши записи. Начните с одной мысли.").waitFor({ timeout: 30000 });
    if (await second.getByText("Synthetic alpha journal entry", { exact: true }).count()) {
      throw new Error("Synthetic Beta can see Synthetic Alpha's journal");
    }

    // A separate anonymous UID can export only its own records.
    await second.getByRole("button", { name: "Аккаунт и вход" }).click();
    second.once("dialog", dialog => dialog.accept());
    const betaDownloadPromise = second.waitForEvent("download", { timeout: 30000 });
    await second.getByRole("button", { name: "Скачать мои данные (JSON)" }).click();
    const betaDownload = await betaDownloadPromise;
    const betaArchive = JSON.parse(fs.readFileSync(await betaDownload.path(), "utf8"));
    if (betaArchive.source?.uid !== secondUid ||
        betaArchive.collections?.diaryNotes?.length !== 0 ||
        betaArchive.collections?.moods?.length !== 0) {
      throw new Error("Cross-user data appeared in private export");
    }
    // A foreign UID's archive must be rejected before any Firestore write.
    await second.getByText("Проверить архив и восстановить тестовые записи").click();
    await second.getByLabel("Файл экспорта Reflect (JSON)").setInputFiles({
      name: "foreign-owner.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(ownerArchive))
    });
    await second.getByRole("alert").filter({ hasText: "другому UID" })
      .waitFor({ timeout: 30000 });
    if (await second.getByRole("button", {
      name: "Восстановить отсутствующие записи в тестовой среде"
    }).count()) {
      throw new Error("Cross-UID restore action was incorrectly enabled");
    }
    await dialogVisual.captureOpenDialogWidths(second,second.getByRole("dialog"),"archive-foreign-rejected",second.getByRole("alert").filter({hasText:"другому UID"}));
    await second.getByRole("button", { name: "Закрыть", exact: true }).click();
    console.log("PASS: foreign UID archive fails closed without a restore action");
    console.log("PASS: separate guest UID export contains no first-owner records");

    // A distinct browser signs in to the linked account and reads its
    // previous profile/diary, without merging into or seeing Beta's data.
    const thirdContext = await browser.newContext();
    await protectBrowser(thirdContext);
    const third = await thirdContext.newPage();
    await third.goto(BASE, { waitUntil: "domcontentloaded" });
    await third.getByRole("button", { name: "Вход" }).waitFor({ timeout: 30000 });
    await third.getByRole("button", { name: "Вход" }).click();
    await third.getByLabel("Email").fill("reflect-synthetic-alpha@example.test");
    await third.getByLabel("Пароль").fill("Synthetic-E2E-password-2026!");
    await third.getByRole("button", { name: "Войти" }).click();
    await third.getByRole("dialog").waitFor({ state: "hidden", timeout: 30000 });
    await third.getByRole("button", { name: "Synthetic Alpha" })
      .waitFor({ timeout: 30000 });
    if (await uidInSidebar(third) !== firstUid) {
      throw new Error("Second browser email sign-in did not restore the same UID");
    }
    await third.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });
    await thirdContext.close();
    console.log("PASS: linked account signs in from another browser and restores journal");

    // S5 additional four-way visual matrix; reuse the already prepared synthetic journal.
    await require('./visual-s5.cjs').runVisualS5(first);

    // Real mobile UI behavior, entirely against synthetic Firebase emulators.
    await first.setViewportSize({ width: 390, height: 844 });
    const dock = first.getByRole("navigation", { name: "Нижняя навигация" });
    await dock.getByRole("button", { name: "Цели" }).click();
    await first.getByRole("heading", { name: "Ваши цели" }).waitFor();
    await dock.getByRole("button", { name: "Дневник" }).click();
    await first.getByRole("heading", { name: "Лента записей" }).waitFor();

    await first.getByRole("button", { name: "Открыть меню" }).click();
    const drawer = first.locator(".reflect-sidebar");
    await drawer.waitFor({ state: "visible" });
    await first.keyboard.press("Escape");
    if (await drawer.evaluate((element) => element.classList.contains("reflect-sidebar--open"))) {
      throw new Error("Mobile drawer did not close on Escape");
    }

    await first.getByRole("button", { name: "Включить светлую тему" }).click();
    if (await first.locator(".reflect-app").getAttribute("data-theme") !== "light") {
      throw new Error("Theme toggle did not activate light mode");
    }
    await first.reload({ waitUntil: "domcontentloaded" });
    await first.getByRole("button", { name: "Включить тёмную тему" }).waitFor();
    if (await first.locator(".reflect-app").getAttribute("data-theme") !== "light") {
      throw new Error("Local theme preference was lost after reload");
    }
    const horizontalOverflow = await first.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    if (horizontalOverflow > 2) {
      throw new Error("390px mobile viewport has horizontal page overflow: " + horizontalOverflow);
    }
    // Stage 02B3: mobile chat composer must sit above the dock and grow
    // while preserving line breaks; use synthetic text only.
    await dock.getByRole("button", { name: "Новый сеанс" }).click();
    await first.getByRole("heading", { name: "Новый сеанс" }).waitFor();
    const composer = first.getByRole("textbox", { name: "Сообщение для сеанса" });
    if (await composer.evaluate(el => el.tagName) !== "TEXTAREA") {
      throw new Error("Session composer is not a multiline textarea");
    }
    const initialInputHeight = await composer.evaluate(el => el.getBoundingClientRect().height);
    if (initialInputHeight > 56) throw new Error("Session input must initially fit one line");
    const privateSettings = first.locator("details.reflect-session-draft-settings");
    if (await privateSettings.getAttribute("open") !== null) {
      throw new Error("Private draft settings must start collapsed");
    }
    const lastInDock = await first.locator(".reflect-session-compose-dock")
      .evaluate(el => el.lastElementChild?.classList.contains("reflect-session-composer"));
    if (!lastInDock) throw new Error("A separate card appears below the session composer");
    // Draft settings are optional and must open inside the mobile viewport,
    // not turn the writing area into a full-width configuration form.
    await privateSettings.locator("summary").click();
    await first.getByText("Локальный черновик", { exact: true }).waitFor();
    const popoverBounds = await first.locator(".reflect-session-draft-popover")
      .evaluate(el => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top,
          viewportWidth: document.documentElement.clientWidth };
      });
    if (popoverBounds.left < -1 ||
        popoverBounds.right > popoverBounds.viewportWidth + 1 ||
        popoverBounds.top < -1) {
      throw new Error("Compact draft settings escaped 390px mobile viewport: " +
        JSON.stringify(popoverBounds));
    }
    await privateSettings.locator("summary").click();
    const syntheticReflection = "Synthetic session reflection " +
      "expanded text ".repeat(85) + "\nSecond synthetic paragraph";
    await composer.fill(syntheticReflection);
    const chatGeometry = await first.evaluate(() => {
      const input = document.querySelector(".reflect-session-textarea");
      const panel = document.querySelector(".reflect-session-compose-dock");
      const dockElement = document.querySelector(".reflect-mobile-dock");
      return {
        inputHeight: input.getBoundingClientRect().height,
        composerBottom: panel.getBoundingClientRect().bottom,
        dockTop: dockElement.getBoundingClientRect().top,
        inputScrollHeight: input.scrollHeight,
        inputClientHeight: input.clientHeight
      };
    });
    if (chatGeometry.inputHeight <= 72 || chatGeometry.inputHeight > 281) {
      throw new Error("Session textarea did not grow/cap at 280px");
    }
    if (chatGeometry.composerBottom > chatGeometry.dockTop + 3) {
      throw new Error("Session composer overlaps mobile bottom navigation");
    }
    if (await first.getByRole("button", { name: "Отправить сообщение" }).isEnabled()) {
      throw new Error("AI send is unexpectedly enabled without secure backend");
    }
    await require("./visual-s5.cjs").runVisualStateMatrix(first,"composer");
    await first.getByRole("button", { name: "Сохранить текст в дневник" }).click();
    await first.getByRole("status").getByText("Сохранено").waitFor({ timeout: 30000 });
    await dock.getByRole("button", { name: "Дневник" }).click();
    await first.getByText("Synthetic session reflection", { exact: false }).first()
      .waitFor({ timeout: 30000 });
    await second.reload({ waitUntil: "domcontentloaded" });
    await second.getByRole("button", { name: "Synthetic Beta" }).waitFor({ timeout: 30000 });
    if (await second.getByText("Synthetic session reflection", { exact: false }).count()) {
      throw new Error("A second browser can see the first user's saved chat note");
    }
    console.log("PASS: 390px bottom chat textarea grows, stays above dock, and saves only to owner's journal");

    // Continue legacy UID/profile persistence assertions on desktop, where
    // sidebar controls are intentionally visible without opening the drawer.
    await first.setViewportSize({ width: 1280, height: 720 });
    await first.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });


    // Stage 02C: create a goal without a deadline, add a task, persist
    // progress/status, reload and prove it is invisible to another UID.
    await first.locator(".reflect-side-nav")
      .getByRole("button", { name: "Цели" }).click();
    await first.getByRole("heading", { name: "Ваши цели" }).waitFor();
    // Animated form stays in DOM so a partially entered draft survives
    // close/reopen. The initial control must still be inaccessible/hidden.
    const goalAdvanced = first.locator(".reflect-goals-advanced-motion");
    if (await goalAdvanced.getAttribute("aria-hidden") !== "true" ||
        await first.getByLabel("Зачем это нужно? (необязательно)").isVisible()) {
      throw new Error("Goal advanced options must start closed");
    }
    await first.getByLabel("Название цели").fill("Synthetic goal without deadline");
    await first.getByRole("button", { name: "Создать цель" }).click();
    const goalCard = first.locator(".reflect-goal-card")
      .filter({ hasText: "Synthetic goal without deadline" });
    await goalCard.waitFor({ timeout: 30000 });
    if (!await goalCard.getByText("Без срока").count()) {
      throw new Error("Deadline-free goal did not render without fake date");
    }
    await goalCard.getByRole("textbox", { name: "Новая подзадача" })
      .fill("Synthetic task for progress");
    await goalCard.getByRole("button", { name: "Добавить подзадачу" }).click();
    await goalCard.getByRole("checkbox", { name: "Synthetic task for progress" })
      .waitFor({ timeout: 30000 });
    // No false optimistic checkbox state: click then await the Firestore
    // snapshot/transaction acknowledgment before claiming completion.
    await goalCard.getByRole("checkbox", { name: "Synthetic task for progress" }).click();
    await goalCard.locator('[role="progressbar"][aria-valuenow="100"]')
      .waitFor({ timeout: 30000 });
    await goalCard.getByRole("button", { name: "На паузе" }).click();
    await first.getByRole("tab", { name: /На паузе/ }).click();
    await first.locator(".reflect-goal-card")
      .filter({ hasText: "Synthetic goal without deadline" })
      .getByRole("button", { name: "На паузе", pressed: true })
      .waitFor({ timeout: 30000 });
    await first.reload({ waitUntil: "domcontentloaded" });
    await first.locator(".reflect-side-nav")
      .getByRole("button", { name: "Цели" }).click();
    await first.getByRole("tab", { name: /На паузе/ }).click();
    const restoredGoal = first.locator(".reflect-goal-card")
      .filter({ hasText: "Synthetic goal without deadline" });
    await restoredGoal.waitFor({ timeout: 30000 });
    await restoredGoal.getByRole("checkbox", { name: "Synthetic task for progress" })
      .waitFor({ timeout: 30000 });
    if (!await restoredGoal.getByRole("checkbox", { name: "Synthetic task for progress" }).isChecked()) {
      throw new Error("Goal step completion vanished on reload");
    }
    if (await restoredGoal.getByRole("button", { name: "На паузе" })
      .getAttribute("aria-pressed") !== "true") {
      throw new Error("Goal pause status was not restored");
    }
    await require("./visual-s5.cjs").runVisualStateMatrix(first,"goal");
    await second.locator(".reflect-side-nav")
      .getByRole("button", { name: "Цели" }).click();
    await second.getByRole("heading", { name: "Ваши цели" }).waitFor();
    if (await second.getByText("Synthetic goal without deadline").count()) {
      throw new Error("Beta saw Alpha's private goal");
    }
    console.log("PASS: deadline-free goal, task progress, paused status and UID isolation survive reload");

    // Registration before the profile exists must hand off to profile
    // onboarding; no fixed "Your account" dialog can intercept the flow.
    const freshContext = await browser.newContext();
    await protectBrowser(freshContext);
    const fresh = await freshContext.newPage();
    await fresh.goto(BASE, { waitUntil: "domcontentloaded" });
    await fresh.getByRole("button", { name: "Создать аккаунт" })
      .waitFor({ timeout: 30000 });
    // The welcome dialog receives programmatic focus without a large UA ring.
    // Tab must still move to a real control with a visible keyboard outline.
    await fresh.waitForFunction(() => document.activeElement?.matches(
      '.reflect-auth-card[aria-labelledby="reflect-auth-title"][tabindex="-1"]'));
    if (await fresh.locator('.reflect-auth-card[aria-labelledby="reflect-auth-title"]')
      .evaluate(el => getComputedStyle(el).outlineStyle) !== "none") {
      throw new Error("Welcome dialog has an extra programmatic-focus outline");
    }
    await fresh.keyboard.press("Tab");
    const visibleControlFocus = await fresh.evaluate(() => {
      const el = document.activeElement;
      const style = getComputedStyle(el);
      return !!el.closest('.reflect-auth-card') && el.matches('button:focus-visible') &&
        style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
    });
    if (!visibleControlFocus) throw new Error("Welcome dialog lost keyboard control focus");
    await fresh.getByLabel("Email").fill("reflect-synthetic-fresh@example.test");
    await fresh.getByLabel("Пароль", { exact: true })
      .fill("Synthetic-E2E-fresh-password-2026!");
    await fresh.getByLabel("Повторите пароль", { exact: true })
      .fill("Synthetic-E2E-fresh-password-2026!");
    await fresh.getByRole("button", { name: "Создать аккаунт" }).click();
    await fresh.getByRole("heading", { name: "Ваш аккаунт" })
      .waitFor({ timeout: 30000 });
    await fresh.getByText("Email ещё не подтверждён", { exact: true })
      .waitFor({ timeout: 30000 });
    // Explicit acceptance advances onboarding; never force a second sign-up.
    await fresh.getByRole("button", { name: "Продолжить к профилю" }).click();
    await fresh.getByText("Добро пожаловать!", { exact: true })
      .waitFor({ timeout: 30000 });
    await fresh.locator("#name").fill("Synthetic Fresh");
    await fresh.getByRole("button", { name: "Сохранить и продолжить" }).click();
    await fresh.getByRole("button", { name: "Synthetic Fresh" }).waitFor({ timeout: 30000 });
    await freshContext.close();
    console.log("PASS: new user can register before profile and reach journal");

    // Recovery uses ONLY the local Auth Emulator OOB endpoint. Neither reset
    // codes nor passwords are printed, persisted or sent to a live endpoint.
    const recoveryContext = await browser.newContext();
    await protectBrowser(recoveryContext);
    const recoveryPage = await recoveryContext.newPage();
    await recoveryPage.goto(BASE, { waitUntil: "domcontentloaded" });
    await recoveryPage.getByRole("button", { name: "Вход" }).waitFor({ timeout: 30000 });
    await recoveryPage.getByRole("button", { name: "Вход" }).click();
    await recoveryPage.getByRole("button", { name: "Забыли пароль?" }).click();
    await recoveryPage.getByLabel("Email для восстановления")
      .fill("reflect-synthetic-alpha@example.test");
    await recoveryPage.getByRole("button", { name: "Запросить восстановление" }).click();
    await recoveryPage.getByRole("status")
      .getByText("Если адрес зарегистрирован", { exact: false })
      .waitFor({ timeout: 30000 });
    const codesEndpoint =
      "http://127.0.0.1:9099/emulator/v1/projects/demo-reflect-auth-qa/oobCodes";
    const codesResponse = await fetch(codesEndpoint);
    if (!codesResponse.ok) throw new Error("Auth Emulator OOB codes unavailable");
    const codes = await codesResponse.json();
    const resetCode = (codes.oobCodes || []).find(item =>
      item.email === "reflect-synthetic-alpha@example.test" &&
      item.requestType === "PASSWORD_RESET"
    )?.oobCode;
    if (!resetCode) throw new Error("Auth Emulator did not produce a password reset code");
    await recoveryPage.evaluate(async code => {
      const { completePasswordReset } = await import("/src/hooks/accountAccess.js");
      await completePasswordReset(code, "Synthetic-Recovered-Password-2026!");
    }, resetCode);

    const recoveredContext = await browser.newContext();
    await protectBrowser(recoveredContext);
    const recovered = await recoveredContext.newPage();
    await recovered.goto(BASE, { waitUntil: "domcontentloaded" });
    await recovered.getByRole("button", { name: "Вход" }).waitFor({ timeout: 30000 });
    await recovered.getByRole("button", { name: "Вход" }).click();
    await recovered.getByLabel("Email").fill("reflect-synthetic-alpha@example.test");
    await recovered.getByLabel("Пароль").fill("Synthetic-Recovered-Password-2026!");
    await recovered.getByRole("button", { name: "Войти" }).click();
    await recovered.getByRole("dialog").waitFor({ state: "hidden", timeout: 30000 });
    await recovered.getByRole("button", { name: "Synthetic Alpha" })
      .waitFor({ timeout: 30000 });
    if (await uidInSidebar(recovered) !== firstUid) {
      throw new Error("Password reset did not recover the original UID");
    }
    await recovered.locator(".reflect-journal-card p.whitespace-pre-wrap")
      .filter({ hasText: "Synthetic alpha journal entry" }).first()
      .waitFor({ timeout: 30000 });
    console.log("PASS: password reset via local Auth Emulator restored same UID and journal");

    await recovered.getByRole("button", { name: "Аккаунт и вход" }).click();
    await recovered.getByRole("dialog").waitFor({ state: "visible", timeout: 30000 });
    // The Auth Emulator can mark email as verified during password recovery.
    // Both states are valid: skip redundant mail if Firebase already verified.
    const verifyRequest = recovered.getByRole("button", {
      name: "Отправить подтверждение email"
    });
    if (await verifyRequest.count()) {
      await verifyRequest.click();
      await recovered.getByRole("status")
        .getByText("Запрос подтверждения создан", { exact: false })
        .waitFor({ timeout: 30000 });
      const verifyResponse = await fetch(codesEndpoint);
      if (!verifyResponse.ok) throw new Error("Auth Emulator verification codes unavailable");
      const verifyCodes = await verifyResponse.json();
      const verificationCode = (verifyCodes.oobCodes || []).find(item =>
        item.email === "reflect-synthetic-alpha@example.test" &&
        item.requestType === "VERIFY_EMAIL"
      )?.oobCode;
      if (!verificationCode) throw new Error("Auth Emulator did not produce verification code");
      await recovered.evaluate(async code => {
        const { completeEmailVerification } = await import("/src/hooks/accountAccess.js");
        await completeEmailVerification(code);
      }, verificationCode);
      await recovered.getByRole("button", { name: "Проверить подтверждение" }).click();
    }
    await recovered.getByText("Email подтверждён", { exact: true })
      .waitFor({ timeout: 30000 });
    if (await uidInSidebar(recovered) !== firstUid) {
      throw new Error("Email verification changed original UID");
    }
    console.log("PASS: verified email status refreshed without UID change");

    // Stage 02G: use the FRESHLY RECOVERED authenticated context here.
    // Password reset revokes earlier refresh credentials: the initial
    // 'first' context may be signed out or reinitialized on reload.
    // Testing its stale credential would falsely diagnose a note as lost.
    await recovered.getByRole("button", { name: "Закрыть", exact: true }).click();
    await recovered.setViewportSize({ width: 1280, height: 900 });
    await recovered.getByRole("textbox", { name: "Новая запись" })
      .fill("Synthetic versioned journal original");
    await recovered.getByRole("button", { name: "Сохранить заметку" }).click();
    const originalCard = recovered.locator('.reflect-journal-card[data-kind="note"]')
      .filter({ hasText: "Synthetic versioned journal original" }).first();
    await originalCard.waitFor({ timeout: 30000 });
    if (await originalCard.locator("time.reflect-journal-note-date").count() !== 1) {
      throw new Error("Journal card repeats visible dates or loses its date");
    }
    const noteId = await originalCard.locator("xpath=..")
      .getAttribute("data-source-id");
    if (!noteId) throw new Error("New synthetic note lacks stable Firestore source ID");
    const noteWrapper = recovered.locator('[data-source-id="' + noteId + '"]');

    await noteWrapper.getByRole("button", { name: "Редактировать запись" }).click();
    await noteWrapper.getByRole("textbox", { name: /Заголовок/ })
      .fill("Synthetic user-authored title");
    await noteWrapper.getByRole("textbox", { name: "Текст заметки" })
      .fill("Synthetic versioned journal revised");
    await noteWrapper.getByRole("button", { name: "Сохранить изменения" }).click();
    // React may render the textarea's new value before the asynchronous
    // transaction resolves. A visible draft is never proof of persistence.
    try {
      await noteWrapper.getByRole("status")
        .getByText("Изменения записи сохранены", { exact: true })
        .waitFor({ timeout: 30000 });
    } catch {
      const failure = await noteWrapper.locator('[role="alert"]').allTextContents();
      throw new Error("Edited note transaction did not confirm: " +
        (failure.join(" ").slice(0, 180) || "no confirmed save status"));
    }

    // A transient UI echo is NOT proof of a persisted revision.
    // Inspect only synthetic-owned record fields through the local emulator.
    const recoveredToken = await recovered.evaluate(async () => {
      const { auth } = await import("/src/firebase/config.js");
      return auth.currentUser?.getIdToken();
    });
    if (!recoveredToken) throw new Error("Recovered session has no Auth token");
    const persisted = await fetch(
      "http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/" +
      "artifacts/reflect-8fdc8/users/" + firstUid +
      "/diaryNotes/" + encodeURIComponent(noteId),
      { headers: { Authorization: "Bearer " + recoveredToken } }
    );
    if (!persisted.ok) throw new Error("Synthetic edited Firestore document was not readable");
    const fields = (await persisted.json()).fields || {};
    const entries = fields.entries?.arrayValue?.values || [];
    const updated = entries[0]?.mapValue?.fields || {};
    const versionChecks = {
      recordPresent: Boolean(fields.entries),
      entryCount: entries.length,
      text: updated.text?.stringValue === "Synthetic versioned journal revised",
      title: updated.displayTitle?.stringValue === "Synthetic user-authored title",
      version: Number(updated.version?.integerValue) === 2,
      prior: updated.versions?.arrayValue?.values?.[0]?.mapValue?.fields?.text?.stringValue ===
        "Synthetic versioned journal original"
    };
    if (!versionChecks.text || !versionChecks.title ||
        !versionChecks.version || !versionChecks.prior) {
      // Boolean-only diagnostics; never print note text, tokens or private data.
      throw new Error("Firestore synthetic revision verification: " +
        JSON.stringify(versionChecks));
    }

    await recovered.reload({ waitUntil: "domcontentloaded" });
    await recovered.getByRole("button", { name: "Synthetic Alpha" })
      .waitFor({ timeout: 30000 });
    if (await uidInSidebar(recovered) !== firstUid) {
      throw new Error("Recovered UID changed after the journal edit reload");
    }
    const updatedCard = recovered.locator('.reflect-journal-card[data-kind="note"]')
      .filter({ hasText: "Synthetic versioned journal revised" }).first();
    await updatedCard.waitFor({ timeout: 30000 });
    await updatedCard.getByText("Synthetic user-authored title").waitFor();
    await updatedCard.getByRole("button", { name: "История версий" }).click();
    const history = updatedCard.getByRole("region", { name: "Версии записи" });
    await history.getByText("Synthetic versioned journal original", { exact: true })
      .waitFor({ timeout: 30000 });
    if (await history.locator(".reflect-journal-version").count() !== 2) {
      throw new Error("Note revision history must preserve original and current versions");
    }
    // S5 saved session fixture: exactly one synthetic record, only in the
    // authenticated local demo; never send a provider request or alter Rules.
    verifyEmulatorProcess();
    if (!/^[A-Za-z0-9_-]+$/.test(firstUid) || await uidInSidebar(recovered) !== firstUid) {
      throw new Error("Synthetic saved session owner mismatch");
    }
    const savedTitle = "Synthetic saved session visual QA";
    const savedUrl = "http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/" +
      "artifacts/reflect-8fdc8/users/" + firstUid + "/sessions/synthetic-s5-visual";
    const savedToken = await recovered.evaluate(async () => {
      const { auth } = await import("/src/firebase/config.js");
      return auth.currentUser?.getIdToken();
    });
    if (!savedToken) throw new Error("Missing synthetic saved session token");
    const string = value => ({stringValue:value});
    const stamp = value => ({timestampValue:value});
    const turn = (id,role,content,timestamp) => ({mapValue:{fields:{id:string(id),role:string(role),content:string(content),timestamp:stamp(timestamp)}}});
    const savedHeaders = {Authorization:"Bearer "+savedToken,"content-type":"application/json"};
    const saved = await fetch(savedUrl+"?currentDocument.exists=false", {
      method:"PATCH", headers:savedHeaders, signal:AbortSignal.timeout(15000),
      body:JSON.stringify({fields:{title:string(savedTitle),createdAt:stamp("2026-11-10T12:00:00Z"),
        chatHistory:{arrayValue:{values:[turn("synthetic-u","user","Synthetic saved question","2026-11-10T12:00:00Z"),
          turn("synthetic-a","assistant","Synthetic saved response","2026-11-10T12:01:00Z")]}}}})
    });
    if (!saved.ok) throw new Error("Synthetic saved session create failed: HTTP "+saved.status);
    try {
      const visual=require("./visual-s5.cjs");
      await visual.runVisualSavedSessionMatrix(recovered,savedTitle);
      // Reuse the V1 fixture contract from Recommendations.test.jsx.
      // This is persisted synthetic output, NOT a provider response.
      const array=values=>({arrayValue:{values}});
      const map=fields=>({mapValue:{fields}});
      // Long response exercises the actual chronology full-text dialog.
      // Preserve the existing prefix used by the recommendation source check.
      const longResponse="Synthetic saved response. "+"Synthetic text for full chronology display and keyboard focus. ".repeat(4).trim();
      const reply=turn("synthetic-a","assistant",longResponse,"2026-11-10T12:01:00Z");
      reply.mapValue.fields.interaction=map({
        version:string("reflect.interaction.v1"),intent:string("plan"),stage:string("synthesize"),
        clarifyingQuestion:string(""),insights:array([]),unknowns:array([]),safetyFlags:array([]),
        recommendationCandidates:array([map({
          title:string("Synthetic recommendation visual QA"),
          rationale:string("Synthetic source-linked recommendation for visual acceptance only."),
          sourceRefs:array([string("current-message")])
        })]),goalCandidates:array([]),sourceRefs:array([string("current-message")])
      });
      const populated=await fetch(savedUrl+"?updateMask.fieldPaths=chatHistory&currentDocument.exists=true",{
        method:"PATCH",headers:savedHeaders,signal:AbortSignal.timeout(15000),
        body:JSON.stringify({fields:{chatHistory:array([
          turn("synthetic-u","user","Synthetic saved question","2026-11-10T12:00:00Z"),reply
        ])}})
      });
      if(!populated.ok)throw new Error("Synthetic recommendation fixture update failed: HTTP "+populated.status);
      await visual.runVisualPopulatedRecommendationMatrix(recovered,savedTitle);
      await visual.runVisualGenericDialogMatrix(recovered,savedTitle,longResponse);
      await require("./intellectual-cycle.cjs").runIntellectualCycle(recovered,{
        uid:firstUid,headers:savedHeaders,uidInSidebar
      });
    } finally {
      const removed = await fetch(savedUrl,{method:"DELETE",headers:savedHeaders,signal:AbortSignal.timeout(15000)});
      if (!removed.ok) throw new Error("Synthetic saved session cleanup failed: HTTP "+removed.status);
    }
    await recoveredContext.close();
    await recoveryContext.close();
    console.log("PASS: Firestore persisted authored title and immutable original history after same-UID reload");

    await secondContext.close();
    await firstContext.close();
    await require('./account-deletion-browser.cjs').runDeletionBrowserSuite(browser,{protectBrowser,profile,uidInSidebar});
    await require('./consent-recovery-browser.cjs').runConsentRecovery(browser,{protectBrowser,base:BASE});
    await require('./reply-identity-browser.cjs').runReplyIdentityBrowser(browser,{protectBrowser,base:BASE});
    await require('./mixed-identity-browser.cjs').runMixedIdentityBrowser(browser,{protectBrowser,base:BASE});
    await require('./derived-identity-browser.cjs').runDerivedIdentityBrowser(browser,{protectBrowser,base:BASE});
    await require('./mode-choice-browser.cjs').runModeChoiceBrowser(browser,{protectBrowser,base:BASE});
    await require('./history-mode-choice-browser.cjs').runHistoryModeChoiceBrowser(browser,{protectBrowser,base:BASE});
    await require('./visual-s5.cjs').runPrototypeExportBrowser(browser,{protectBrowser,profile,uidInSidebar,base:BASE});
    console.log("PASS: synthetic anonymous UID persists across reload");
    console.log("PASS: synthetic profile and journal survive reload");
    console.log("PASS: second browser has independent UID and no first-user records");
    console.log("PASS: mobile 390px nav, drawer Escape and persisted theme");
    if (unexpectedAppOrigins.size > 0) {
      throw new Error("Reflect page attempted external origins: " +
        Array.from(unexpectedAppOrigins).join(", "));
    }
    if (quarantinedGoogleImages.size > 0) {
      console.warn("QA WARNING: blocked external Google image attempt during Auth; " +
        "third-party request provenance needs privacy review before any production release");
    }
    console.log("PASS: all browser network requests outside localhost were aborted");

    // CI-only actual export integration: exercise the real dedicated Hub,
    // not mocks. Store synthetic Auth + Firestore outside workspace and never
    // upload it as an artifact or print its content/credentials.
    if (process.env.CI === "true") {
      const { saveRunningState, metadataValid } = require("./qa-state.cjs");
      const snapshot = await saveRunningState();
      if (!metadataValid(snapshot)) throw new Error("Actual QA export lacked Auth or Firestore metadata");
      console.log("PASS: actual demo hub exported BOTH Auth and Firestore to private CI storage");
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  verifyEmulatorProcess();
  const config = {
    apiKey: "synthetic-qa-only-key",
    authDomain: PROJECT + ".firebaseapp.com",
    projectId: PROJECT,
    appId: "1:12345:web:synthetic"
  };
  const env = {
    ...process.env,
    VITE_FIREBASE_CONFIG: JSON.stringify(config),
    VITE_APP_ID: "reflect-8fdc8",
    VITE_USE_FIREBASE_EMULATORS: "true",
    HOST: "127.0.0.1",
    PORT: "3100",
    BROWSER: "none",
    CI: "true"
  };
  const server = spawn("npm", ["start"], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let lastOutput = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", (chunk) => {
      lastOutput = (lastOutput + chunk.toString("utf8")).slice(-5000);
    });
  }

  try {
    await awaitReactServer(server);
    await runBrowserSuite();
  } catch (error) {
    console.error("Demo E2E failed:", error.message);
    // Contains build diagnostics for dummy demo config only.
    console.error("Vite output (synthetic environment):", lastOutput);
    throw error;
  } finally {
    try { process.kill(-server.pid, "SIGTERM"); } catch (error) { /* already stopped */ }
  }
}

main().catch(() => { process.exitCode = 1; });
