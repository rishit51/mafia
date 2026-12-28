const { JSDOM } = require("jsdom"),
  assert = require("node:assert/strict"),
  WS = require("ws");
const url = "http://127.0.0.1:" + Number(process.argv[2] || 8000) + "/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clients = [];
async function until(test, ms = 10000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw Error("timeout " + test);
    await sleep(50);
  }
}
(async () => {
  const html = await (await fetch(url)).text(),
    js = await (await fetch(url + "static/app.js")).text();
  async function player(i, room) {
    const w = new JSDOM(html, {
      url: url + (room ? "?room=" + room : ""),
      runScripts: "outside-only",
      pretendToBeVisual: true,
    }).window;
    const c = { w, get: (id) => w.document.getElementById(id), opens: 0 };
    clients.push(c);
    w.scrollTo = () => {};
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.fetch = (path, opts) => fetch(new URL(path, url), opts);
    w.WebSocket = class extends WS {
      constructor(u) {
        super(u);
        c.socket = this;
        this.on("message", (buf) => {
          let m = JSON.parse(buf);
          if (m.type === "STATE_SYNC") c.state = m;
          else if (m.type === "ERROR") throw Error(m.message);
        });
        this.on("open", () => c.opens++);
      }
    };
    w.eval(js);
    await sleep(20);
    c.get("input-player-name").value = "Bot " + i;
    c.get("input-player-name").dispatchEvent(new w.Event("input"));
    c.get("btn-home-submit").click();
    await until(() => c.state?.phase === "LOBBY");
    return c;
  }
  const host = await player(0);
  await Promise.all(
    Array.from({ length: 13 }, (_, i) => player(i + 1, host.state.room_code)),
  );
  const online = () =>
    clients.every(
      (c) => c.state.players.filter((p) => p.is_connected).length === 14,
    );
  await until(online);
  host.get("btn-start-game").click();
  await until(() => clients.every((c) => c.state.phase === "ROLE_REVEAL"));
  for (const c of clients) {
    c.role = c.state.me.role;
    c.id = c.state.me.id;
    c.get("btn-ready").click();
  }
  await until(() => clients.every((c) => c.state.phase === "INTRO"));
  console.log("14 JS clients joined through form and clicked Ready");
  async function storm(count) {
    const start = Date.now();
    for (const c of clients) c.socket.terminate();
    await until(() =>
      clients.every(
        (c) => !c.get("reconnect-banner").classList.contains("hidden"),
      ),
    );
    await until(
      () =>
        clients.every(
          (c) =>
            c.opens === count &&
            c.get("reconnect-banner").classList.contains("hidden"),
        ) && online(),
    );
    for (const c of clients) {
      assert.equal(c.role, c.state.me.role);
      assert.equal(c.id, c.state.me.id);
    }
    console.log(
      "All 14 auto-reconnected",
      host.state.phase,
      Date.now() - start,
      "ms",
    );
  }
  await storm(2);
  await until(() => clients.every((c) => c.state.phase === "NIGHT"), 35000);
  await storm(3);
  assert.equal(clients.filter((c) => c.state.me.is_host).length, 1);
  console.log("PASS");
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    clients.forEach((c) => {
      c.socket?.terminate();
      c.w.close();
    });
  });
