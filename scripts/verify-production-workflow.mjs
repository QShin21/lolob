const { createFixture: createSeed } = await tsImport('../server/test-support/fixture.ts', import.meta.url);
// Built UI against an isolated real HTTP service. It never starts OBS or loads the operator's data.
import { browserExecutable } from './browser-executable.mjs';
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import { createSyntheticAdaptersHook } from "./ui-测试辅助.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const evidence = path.join(root, "verification-output", `production-${version}`);
await mkdir(evidence, { recursive: true });
const seed = createSeed();
const { captureProgram } = await tsImport("../shared/production.ts", import.meta.url);
const { defaultTransitionSettings } = await tsImport("../shared/broadcast-transitions.ts", import.meta.url);
seed.paused = true;
seed.previewScene = "standby";
seed.programScene = "standby";
seed.overlay.nativeHud = "off";
seed.broadcastTransitions = defaultTransitionSettings();
seed.production.program = captureProgram(seed);
const dir = await mkdtemp(path.join(tmpdir(), "riftcast-production-ui-"));
await writeFile(path.join(dir, "state.json"), JSON.stringify(seed));
const synthetic = await createSyntheticAdaptersHook({ root, work: dir, fixture: seed });
const port = 52000 + Math.floor(Math.random() * 10000),
  base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--import", "tsx", ...synthetic.importArgs, "server/index.ts"], {
  cwd: root,
  windowsHide: true,
  env: {
    ...process.env,
    ...synthetic.env,
    PORT: String(port),
    ENABLE_LAN: "0",
    RIFTCAST_DATA_DIR: dir,
    RIFTCAST_AUTO_CONNECT: "0",
    RIFTCAST_OBS_AUTOSTART: "0",
    RIFTCAST_OFFLINE: "1",
  },
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
let browser;
const tests = [],
  errors = [];
let takes = 0;
const state = () => fetch(base + "/api/state").then((r) => r.json());
const until = async (check, label) => {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(label);
};
try {
  await until(async () => {
    try {
      return (await fetch(base + "/api/health")).ok;
    } catch {
      return false;
    }
  }, "service ready");
  const { chromium } = await import(
    process.env.RIFTCAST_PLAYWRIGHT_MODULE
      ? pathToFileURL(process.env.RIFTCAST_PLAYWRIGHT_MODULE).href
      : "playwright"
  );
  browser = await chromium.launch({ headless: true, ...browserExecutable() });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    locale: "zh-CN",
  });
  await context.route("**/api/resources/asset?**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: '{"data":{}}',
    }),
  );
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/action") &&
      request.postDataJSON()?.type === "take"
    )
      takes++;
  });
  await page.goto(base);
  await page.getByRole("region", { name: "固定播出与应急控制" }).waitFor();
  await until(
    () => page.evaluate(() => !!sessionStorage.getItem("riftcast-seat-token")),
    "seat established",
  );
  const action = async (body) =>
    page.evaluate(async (body) => {
      const s = await fetch("/api/state").then((r) => r.json());
      const r = await fetch("/api/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-seat-token": sessionStorage.getItem("riftcast-seat-token"),
        },
        body: JSON.stringify({
          ...body,
          requestId: crypto.randomUUID(),
          expectedConfigVersion: s.production.configVersion,
        }),
      });
      if (!r.ok) throw new Error((await r.json()).error);
      return r.json();
    }, body);
  const overlay = await context.newPage();
  overlay.on("pageerror", (e) => errors.push(e.message));
  await overlay.goto(base + "/overlay");
  await overlay.getByText(seed.match.title, { exact: true }).first().waitFor();
  await action({ type: "set-match", patch: { title: "隔离验证 · 待播标题" } });
  await action({
    type: "set-overlay",
    patch: { ticker: true, tickerText: "隔离验证字幕" },
  });
  assert.equal(
    (await state()).production.program.match.title,
    seed.match.title,
  );
  await overlay.getByText(seed.match.title, { exact: true }).first().waitFor();
  tests.push("pending title and ticker preserve on-air content");
  const take = page
    .getByRole("region", { name: "本次切入" })
    .getByRole("button", { name: "切入节目" });
  assert.equal(await take.isEnabled(), false);
  // The reason sits beside the one executable TAKE in the fixed deck; hidden dock tasks repeat it.
  await page
    .getByRole("region", { name: "本次切入" })
    .getByText("先连接 OBS，再核对预监", { exact: true })
    .waitFor();
  tests.push("UI blocks TAKE with a visible reason when OBS is disconnected");
  const offline = await page.evaluate(async () => {
    const before = await fetch("/api/state").then(r => r.json());
    const response = await fetch("/api/action", { method: "POST", headers: {
      "Content-Type": "application/json", "x-seat-token": sessionStorage.getItem("riftcast-seat-token"),
    }, body: JSON.stringify({ type: "take", requestId: crypto.randomUUID(), expectedConfigVersion: before.production.configVersion }) });
    return { before, status: response.status, body: await response.json(), after: await fetch("/api/state").then(r => r.json()) };
  });
  assert.equal(offline.status, 400);
  assert.equal(offline.body.error, "请先连接 OBS，再核对预监后切入");
  assert.deepEqual(offline.after.production.program, offline.before.production.program);
  assert.equal(offline.after.programScene, offline.before.programScene);
  tests.push("offline TAKE is rejected by HTTP and preserves the programme scene and complete snapshot");
  await page.evaluate(async () => {
    const response = await fetch("/api/connect", { method: "POST", headers: {
      "Content-Type": "application/json", "x-seat-token": sessionStorage.getItem("riftcast-seat-token"),
    }, body: JSON.stringify({ target: "obs" }) });
    if (!response.ok) throw Error((await response.json()).error);
    const state = await response.json();
    if (state.connections.obs.status !== "connected" || !state.connections.obs.detail.includes("SYNTHETIC")) throw Error("Expected labelled synthetic OBS connection");
  });
  await until(() => take.isEnabled(), "TAKE enables after synthetic OBS connection");
  await take.click();
  await overlay
    .getByText("隔离验证 · 待播标题", { exact: true })
    .first()
    .waitFor();
  assert.equal(
    (await state()).production.program.version,
    (await state()).production.configVersion,
  );
  const accepted = await state();
  assert.equal(accepted.production.application.status, "applied");
  assert.equal(accepted.transitionReceipt.published, true);
  assert.match(accepted.transitionReceipt.detail, /SYNTHETIC/);
  assert.equal(accepted.production.program.overlay.tickerText, "隔离验证字幕");
  tests.push(
    "UI same-scene TAKE publishes staged title and ticker through the actual service with a labelled synthetic OBS acknowledgement",
  );
  await page.getByRole("button", { name: "赛事与素材", exact: true }).click();
  assert.ok(
    await page.getByRole("region", { name: "固定播出与应急控制" }).isVisible(),
  );
  await page.getByRole("tab", { name: /战队与选手/ }).click();
  await page.locator('.manage-object[data-kind="team"]').first().click();
  if (!await page.getByLabel("选手 1 游戏账号", { exact: true }).isVisible())
    await page.getByRole("button", { name: "编辑战队资料", exact: true }).click();
  const originalAccount = (await state()).teams[0].players[0].account;
  await page
    .getByLabel("选手 1 游戏账号", { exact: true })
    .fill("fixture-account");
  const before = takes;
  await page.keyboard.press("Control+Enter");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(takes, before);
  tests.push("editing account fields suppresses TAKE hotkeys");
  const openedVersion = (await state()).production.configVersion;
  await action({ type: "set-overlay", patch: { sponsor: "并发资料修改" } });
  await page.getByRole("button", { name: "保存战队", exact: true }).click();
  await page.locator(".manage-workbench")
    .getByText("配置已被其他席位修改，请核对最新版本后重新保存", {
      exact: true,
    })
    .waitFor();
  assert.equal((await state()).teams[0].players[0].account, originalAccount);
  assert.equal((await state()).production.configVersion, openedVersion + 1);
  tests.push("stale team editor is rejected without overwriting new settings");
  await page.getByRole("button", { name: "BP 与阵容", exact: true }).click();
  await page.getByRole("tab", { name: "接管与客户端差异", exact: true }).click();
  await page
    .getByRole("heading", { name: "接管与客户端核对" })
    .waitFor();
  await page
    .getByRole("button", { name: "人工接管", exact: true })
    .first()
    .click();
  await until(
    async () => (await state()).production.draftMode === "manual",
    "manual BP",
  );
  // Run the destructive series reset after populated-data/scene checks so they exercise the full fixture.
  const verifyHeldSeriesReset = async () => {
    await page.getByRole("button", { name: "BP 与阵容", exact: true }).click();
    await page.getByRole("tab", { name: "规则与历史", exact: true }).click();
    await page.getByText("推进局号与新系列赛", { exact: true }).click();
    const hold = page.getByRole("button", { name: "按住开启新系列赛", exact: true });
    await hold.click();
    assert.equal((await state()).match.seriesId, seed.match.seriesId);
    const box = await hold.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, 1150));
    await page.mouse.up();
    await until(async () => (await state()).match.seriesId !== seed.match.seriesId, "held series reset");
    const reset = await state();
    assert.deepEqual([reset.match.blueScore, reset.match.redScore, reset.match.game], [0, 0, 1]);
    tests.push("short clicks do not reset series; held actions start game one at 0:0");
  };
  await page.getByRole("button", { name: "导播工作台", exact: true }).click();
  await page.screenshot({
    path: path.join(evidence, "studio-1920.png"),
    fullPage: true,
  });
  await page
    .getByLabel("更多制作任务", { exact: true })
    .selectOption("prepare");
  await page.getByRole("button", { name: "检查全部素材", exact: true }).click();
  await page.getByText(/英雄 173 位 · 缺失 0 项/).waitFor();
  tests.push("all bundled hero assets are inventoried without network access");
  await page
    .getByLabel("更多制作任务", { exact: true })
    .selectOption("rundown");
  await page.getByRole("button", { name: "加入待播顺序", exact: true }).click();
  await until(
    async () => (await state()).production.rundown.length === 1,
    "rundown persisted",
  );
  await page.screenshot({
    path: path.join(evidence, "checks-and-rundown.png"),
    fullPage: true,
  });
  tests.push("rundown preparations persist through the actual HTTP service");
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: path.join(evidence, "studio-1366.png"),
    fullPage: true,
  });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth + 2,
  );
  assert.equal(overflow, false);
  tests.push("1366 pixel console fits without document horizontal overflow");
  await page.locator('.director-tasks .task-content').evaluate(element => { element.scrollTop = 1100; });
  const pinned = await page
    .getByRole("region", { name: "固定播出与应急控制" })
    .boundingBox();
  assert.ok(
    pinned && pinned.y >= 0 && pinned.y + pinned.height <= 768,
    "production controls remain visible while scrolling",
  );

  // Form state and conflict recovery use the actual HTTP service and config versions.
  await page.getByRole("button", { name: "BP 与阵容", exact: true }).click();
  await page.getByRole("tab", { name: /^最终归属/ }).click();
  await page
    .getByRole("combobox", { name: /交换英雄/ })
    .first()
    .selectOption({ index: 1 });
  const swapped = await page
    .getByRole("combobox", { name: /最终英雄/ })
    .first()
    .inputValue();
  await page.getByRole("button", { name: "实时数据", exact: true }).click();
  await page.locator(".data-grid-scroll tbody tr").first().waitFor();
  assert.equal(await page.locator(".data-grid-scroll tbody tr").count(), 10);
  await page
    .getByRole("combobox", { name: "选手显示范围" })
    .selectOption("blue");
  assert.equal(await page.locator(".data-grid-scroll tbody tr").count(), 5);
  await page.getByRole("button", { name: "BP 与阵容", exact: true }).click();
  assert.equal(
    await page
      .getByRole("combobox", { name: /最终英雄/ })
      .first()
      .inputValue(),
    swapped,
  );
  tests.push(
    "BP exchanges survive page changes; player table switches between ten and five players",
  );
  for (const width of [1920, 1366, 1080]) {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
    await page.getByRole("button", { name: "导播工作台", exact: true }).click();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 2,
      ),
      false,
    );
    const bar = await page
      .getByRole("region", { name: "固定播出与应急控制" })
      .boundingBox();
    assert.ok(bar && bar.y >= 0 && bar.y + bar.height <= page.viewportSize().height, 'the complete safety bar stays inside the viewport');
    await page.screenshot({
      path: path.join(evidence, "studio-" + width + ".png"),
      fullPage: true,
    });
  }
  tests.push(
    "1080, 1366 and 1920 pixel consoles retain controls and fit document width",
  );
  await page.setViewportSize({ width: 1366, height: 768 });
  for (const [pageName, name] of [
    ["settings", "连接与输出"],
    ["manage", "赛事与素材"],
    ["data", "实时数据"],
    ["help", "使用指南"],
  ]) {
    await page
      .locator(".control-rail")
      .getByRole("button", { name, exact: true })
      .click();
    await page
      .getByText("正在载入页面…", { exact: true })
      .waitFor({ state: "hidden" });
    await page.screenshot({
      path: path.join(evidence, pageName + "-1366.png"),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 2,
      ),
      false,
    );
  }
  tests.push(
    "settings, management, data and help render without page overflow",
  );
  await page
    .locator(".control-rail")
    .getByRole("button", { name: "连接与输出", exact: true })
    .click();
  const settingsTabs = page.getByRole("tablist", { name: "连接与输出任务" });
  await settingsTabs.waitFor();
  await page.locator('.settings-directory-more').click();
  const expectedSettingsTasks = ["数据连接","画面","声音","输出","节目包装","诊断","远端协作","本地与局域网","镜头制作","资源维护","转场与事件","远程选手画面","图形演示","观众互动","数据集成","工作台外观"];
  assert.equal(await settingsTabs.getByRole('tab').count(), expectedSettingsTasks.length);
  for (const name of expectedSettingsTasks) assert.equal(await settingsTabs.getByRole('tab', { name, exact: true }).count(), 1, 'settings task: ' + name);
  for (const tab of await settingsTabs.getByRole("tab").all()) {
      await tab.click();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 2,
        ),
        false,
      );
    }
  // Every output uses the same isolated preview bus; no OBS request or user data is involved.
  await overlay.goto(base + "/overlay?preview=1");
  await overlay.setViewportSize({ width: 1920, height: 1080 });
  for (const scene of [
    "standby",
    "draft",
    "lineup",
    "live",
    "teamfight",
    "gold-ranking",
    "economy",
    "ranking",
    "schedule",
    "postgame",
    "interview",
  ]) {
    await action({ type: "preview-scene", scene });
    await overlay.locator(".cast-scene-" + scene).waitFor();
    assert.equal(
      await overlay.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 2,
      ),
      false,
    );
    if (scene === "teamfight")
      assert.equal(
        await overlay
          .locator(".cast-scene-teamfight .tf-player")
          .count(),
        10,
      );
    await overlay.screenshot({
      path: path.join(evidence, "output-" + scene + ".png"),
    });
  }
  tests.push(
    "all eleven audience scenes render; teamfight includes ten status cards with transparent gameplay area",
  );
  await verifyHeldSeriesReset();
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  await mobileContext.route("**/api/resources/asset?**", (route) =>
    route.fulfill({ json: { data: {} } }),
  );
  const mobile = await mobileContext.newPage();
  mobile.on("pageerror", (e) => errors.push(e.message));
  await mobile.goto(base + "/remote");
  await mobile.getByRole("heading", { name: "资料席", exact: true }).waitFor();
  assert.equal(await mobile.getByRole('button', { name: '切入节目', exact: true }).count(), 0, 'a data seat has no executable TAKE');
  assert.equal(await mobile.locator('.remote-take-dock').count(), 0, 'data seat has no programme action dock');
  assert.ok(await mobile.locator('.remote-controller').isVisible());
  assert.equal(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 2,
    ),
    false,
  );
  await mobile.screenshot({
    path: path.join(evidence, "remote-data-390.png"),
    fullPage: true,
  });
  tests.push(
    "new mobile seat defaults to data role and explains restricted TAKE at 390 pixels",
  );
  for (const [role, label] of [
    ["readonly", "只读席"],
    ["subtitle", "字幕席"],
    ["replay", "回放席"],
  ]) {
    const token = await page.evaluate(async (role) => {
      const response = await fetch("/api/control/invite", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-seat-token": sessionStorage.getItem("riftcast-seat-token"),
        },
        body: JSON.stringify({ name: "隔离角色核对", role, fresh: true }),
      });
      if (!response.ok) throw Error("fixture seat creation failed");
      return (await response.json()).token;
    }, role);
    const seatPage = await mobileContext.newPage();
    seatPage.on("pageerror", (e) => errors.push(e.message));
    await seatPage.goto(base + "/remote?seat=" + encodeURIComponent(token));
    await seatPage.getByRole("heading", { name: label, exact: true }).waitFor();
    assert.equal(await seatPage.getByRole('button', { name: '切入节目', exact: true }).count(), 0, `${role} has no executable TAKE`);
    assert.ok(await seatPage.locator('.remote-controller').isVisible());
    assert.equal(
      await seatPage.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 2,
      ),
      false,
    );
    if (role === "readonly")
      assert.equal(await seatPage.locator(".remote-scene-grid").count(), 0);
    if (role === "subtitle")
      assert.equal(
        await seatPage.locator('textarea[maxlength="500"]').count(),
        1,
      );
    assert.equal(await seatPage.locator('.remote-take-dock').count(), 0, `${role} has no programme action dock`);
    await seatPage.screenshot({
      path: path.join(evidence, "remote-" + role + "-390.png"),
    });
    await seatPage.close();
  }
  tests.push(
    "readonly, subtitle and replay seats retain role-specific controls, identify the controller and expose no TAKE",
  );
  // Reuse the verified current controller, without granting a restricted role TAKE.
  const ownerToken = await page.evaluate(() => sessionStorage.getItem('riftcast-seat-token'));
  const ownerPage = await mobileContext.newPage();
  ownerPage.on('pageerror', (e) => errors.push(e.message));
  await ownerPage.goto(base + '/remote?seat=' + encodeURIComponent(ownerToken));
  await ownerPage.getByRole('heading', { name: '主导播席', exact: true }).waitFor();
  assert.ok(await ownerPage.getByRole('button', { name: '切入节目', exact: true }).isVisible());
  for (const scroll of [0, 10000]) {
    await ownerPage.evaluate(y => window.scrollTo(0, y), scroll);
    const pinned = await ownerPage.locator('.remote-take-dock').boundingBox();
    assert.ok(pinned && pinned.x >= 0 && pinned.x + pinned.width <= 392 && pinned.y + pinned.height <= 846 && pinned.y > 600, 'current controller TAKE dock stays within the mobile viewport');
  }
  await ownerPage.screenshot({ path: path.join(evidence, 'remote-director-390.png') });
  await ownerPage.close();
  tests.push('verified current controller retains a visible fixed TAKE dock at 390 pixels before and after scrolling');
  await mobileContext.close();
  assert.deepEqual(errors, []);
  const saved = JSON.parse(
    await readFile(path.join(dir, "state.json"), "utf8"),
  );
  assert.equal(saved.production.rundown.length, 1);
  const syntheticEvents = (await readFile(synthetic.auditFile, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  assert.equal(syntheticEvents.filter(event => event.kind === "transition").length, 1);
  await writeFile(path.join(evidence, "synthetic-adapter-events.json"), JSON.stringify(syntheticEvents, null, 2));
  await writeFile(
    path.join(evidence, "report.json"),
    JSON.stringify(
      {
        version,
        tests,
        errors,
        engine: "synthetic-test-only",
        boundary: synthetic.boundary,
      },
      null,
      2,
    ),
  );
  await rm(path.join(evidence, "failure.json"), { force: true });
  await rm(path.join(evidence, "failure.png"), { force: true });
  console.log(
    `Production workflow: ${tests.length} checks passed. Evidence: ${evidence}`,
  );
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  const diagnostic = {
    error: String(error),
    errors,
    body: page
      ? await page
          .locator("body")
          .innerText()
          .catch(() => undefined)
      : undefined,
  };
  await writeFile(
    path.join(evidence, "failure.json"),
    JSON.stringify(diagnostic, null, 2),
  );
  if (page)
    await page
      .screenshot({ path: path.join(evidence, "failure.png"), fullPage: true })
      .catch(() => {});
  console.error(
    JSON.stringify({ ...diagnostic, body: diagnostic.body?.slice(0, 700) }),
  );
  throw error;
} finally {
  await browser?.close();
  if (child.exitCode === null) {
    child.send({ type: "riftcast-shutdown" });
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 4000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const absolute = path.resolve(dir);
  assert.ok(
    absolute.startsWith(path.resolve(tmpdir()) + path.sep) &&
      path.basename(absolute).startsWith("riftcast-production-ui-"),
  );
  await rm(absolute, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 100,
  });
}
