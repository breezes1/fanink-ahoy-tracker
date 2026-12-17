"use strict";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { createTracker, createWebTracker, createMiniTracker } = require("../src/index");
const { createWebRuntime } = require("../src/runtime-web");
const { createMiniRuntime } = require("../src/runtime-mini");

function createMemoryRuntime(options) {
  const store = {};
  const requests = [];
  let nowMs = options && options.nowMs ? options.nowMs : Date.parse("2026-12-16T08:00:00+08:00");
  let uuidIndex = 0;
  const uuids = (options && options.uuids) || [];
  let requestImpl = options && options.requestImpl;

  return {
    store,
    requests,
    setNow(nextNowMs) {
      nowMs = nextNowMs;
    },
    now() {
      return nowMs;
    },
    uuid() {
      const value = uuids[uuidIndex] || `uuid-${uuidIndex + 1}`;
      uuidIndex += 1;
      return value;
    },
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    setItem(key, value) {
      store[key] = String(value);
    },
    removeItem(key) {
      delete store[key];
    },
    async request(payload) {
      requests.push(payload);
      if (requestImpl) {
        return requestImpl(payload, requests.length);
      }
      return { status: 200, body: {} };
    }
  };
}

describe("Ahoy tracker", () => {
  let runtime;
  let tracker;

  beforeEach(() => {
    runtime = createMemoryRuntime({
      uuids: [
        "visitor-1",
        "visit-1",
        "event-1",
        "event-2",
        "visit-2",
        "event-3"
      ]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
  });

  it("ensureVisit 会生成访客和访问令牌并创建 Visit", async () => {
    const visit = await tracker.ensureVisit();

    assert.equal(visit.visitor_token, "visitor-1");
    assert.equal(visit.visit_token, "visit-1");
    assert.equal(runtime.requests.length, 1);
    assert.equal(runtime.requests[0].url, "https://api.example.com/ahoy/visits");
    assert.deepEqual(runtime.requests[0].body, {
      visit_token: "visit-1",
      visitor_token: "visitor-1",
      js: true
    });
  });

  it("创建 Visit 时带上官方 ahoy.js 同款的落地页和来源地址", async () => {
    runtime.getVisitContext = function () {
      return {
        platform: "Web",
        landing_page: "https://b.example.com/invite?referral_code=AbCdEf",
        referrer: "https://www.baidu.com/s?wd=zhifutong",
        screen_width: 390,
        screen_height: 844
      };
    };

    await tracker.ensureVisit();

    assert.deepEqual(runtime.requests[0].body, {
      visit_token: "visit-1",
      visitor_token: "visitor-1",
      js: true,
      platform: "Web",
      landing_page: "https://b.example.com/invite?referral_code=AbCdEf",
      referrer: "https://www.baidu.com/s?wd=zhifutong",
      screen_width: 390,
      screen_height: 844
    });
  });

  it("没有来源地址时不传空 referrer", async () => {
    runtime.getVisitContext = function () {
      return {
        platform: "Web",
        landing_page: "https://b.example.com/home",
        referrer: ""
      };
    };

    await tracker.ensureVisit();

    assert.equal(runtime.requests[0].body.landing_page, "https://b.example.com/home");
    assert.equal(Object.prototype.hasOwnProperty.call(runtime.requests[0].body, "referrer"), false);
  });

  it("上次没发出去的事件会在下次创建或复用 visit 时补发", async () => {
    runtime.setItem("ahoy_event_queue", JSON.stringify([
      {
        id: "queued-event",
        name: "page_view",
        properties: { product: "B_WEB", path: "/home" },
        time: "2026-12-16T08:00:00.000Z",
        js: true,
        visit_token: "visit-old",
        visitor_token: "visitor-1"
      }
    ]));
    runtime.setItem("ahoy_visitor_token", "visitor-1");
    runtime.setItem("ahoy_visit_token", "visit-old");
    runtime.setItem("ahoy_visit_started_at", String(Date.parse("2026-12-16T08:00:00+08:00")));

    await tracker.ensureVisit();

    const eventRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/events"));
    assert.equal(eventRequest.body.visit_token, "visit-old");
    assert.equal(eventRequest.body.visitor_token, "visitor-1");
    assert.equal(eventRequest.body.events[0].id, "queued-event");
    assert.equal(runtime.getItem("ahoy_event_queue"), "[]");
  });

  it("补发失败事件时仍挂到原来的 visit", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-1", "visit-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });

    await tracker.trackPageView({ path: "/home" });
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    runtime.setItem("ahoy_event_queue", JSON.stringify([
      {
        id: "old-visit-event",
        name: "page_leave",
        properties: { product: "B_WEB", path: "/home", duration_ms: 1000 },
        time: "2026-12-16T08:00:10.000Z",
        js: true,
        visit_token: "visit-1",
        visitor_token: "visitor-1"
      }
    ]));

    await tracker.ensureVisit();

    const replayRequest = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events")).pop();
    assert.equal(replayRequest.body.visit_token, "visit-1");
    assert.equal(replayRequest.body.events[0].id, "old-visit-event");
  });

  it("Web flush 优先用 sendBeacon 发出事件", async () => {
    runtime.sendBeacon = function (payload) {
      runtime.requests.push(payload);
      return true;
    };

    await tracker.trackPageView({ path: "/home" });

    const beaconRequest = runtime.requests.find((item) => item.beacon);
    assert.equal(beaconRequest.url, "https://api.example.com/ahoy/events");
    assert.equal(beaconRequest.body.visit_token, "visit-1");
    assert.equal(beaconRequest.body.events[0].name, "page_view");
    assert.equal(beaconRequest.body.events[0].js, true);
    assert.equal(runtime.requests.filter((item) => item.url.endsWith("/ahoy/events") && !item.beacon).length, 0);
  });

  it("30 分钟内重复 ensureVisit 不换 visit_token", async () => {
    await tracker.ensureVisit();
    runtime.setNow(Date.parse("2026-12-16T08:20:00+08:00"));
    const visit = await tracker.ensureVisit();

    assert.equal(visit.visit_token, "visit-1");
    assert.equal(runtime.requests.length, 1);
  });

  it("createWebTracker 后立刻创建 Visit，不必先打页面事件", async () => {
    runtime.getVisitContext = function () {
      return {
        platform: "Web",
        landing_page: "https://b.example.com/invite?referral_code=AbCdEf",
        referrer: "https://www.douyin.com/"
      };
    };

    const webTracker = createWebTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });

    assert.equal(runtime.requests.length, 1);
    assert.equal(runtime.requests[0].url, "https://api.example.com/ahoy/visits");
    assert.equal(runtime.requests[0].body.landing_page, "https://b.example.com/invite?referral_code=AbCdEf");
    assert.equal(runtime.requests[0].body.referrer, "https://www.douyin.com/");
    await webTracker.flush();
  });

  it("Web 创建 Visit 后地址变了，落地页仍是创建 tracker 时的地址", async () => {
    let landingPage = "https://b.example.com/invite?referral_code=AbCdEf&utm_source=douyin";
    runtime.getVisitContext = function () {
      return {
        platform: "Web",
        landing_page: landingPage,
        referrer: "https://www.baidu.com/s?wd=zhifutong"
      };
    };

    const webTracker = createWebTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
    landingPage = "https://b.example.com/home";
    await webTracker.trackPageView({ path: "/home" });

    const visitRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits"));
    assert.equal(visitRequest.body.landing_page, "https://b.example.com/invite?referral_code=AbCdEf&utm_source=douyin");
    assert.equal(visitRequest.body.referrer, "https://www.baidu.com/s?wd=zhifutong");
  });

  it("并行 ensureVisit 只创建一次 Visit", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "visitor-2", "visit-2"],
      requestImpl() {
        return new Promise((resolve) => {
          setTimeout(() => resolve({ status: 200, body: {} }), 20);
        });
      }
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });

    await Promise.all([tracker.ensureVisit(), tracker.ensureVisit()]);

    const visitRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits"));
    assert.equal(visitRequests.length, 1);
    assert.equal(visitRequests[0].body.visit_token, "visit-1");
  });

  it("复用未过期 visit 后，换新 visit 用当时页面做落地页", async () => {
    let landingPage = "https://b.example.com/home";
    runtime.getVisitContext = function () {
      return {
        platform: "Web",
        landing_page: landingPage
      };
    };
    runtime.setItem("ahoy_visitor_token", "visitor-keep");
    runtime.setItem("ahoy_visit_token", "visit-keep");
    runtime.setItem("ahoy_visit_started_at", String(Date.parse("2026-12-16T08:00:00+08:00")));

    const webTracker = createWebTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
    await webTracker.flush();
    assert.equal(runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits")).length, 0);

    landingPage = "https://b.example.com/later";
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    await webTracker.ensureVisit();

    const visitRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits"));
    assert.equal(visitRequest.body.landing_page, "https://b.example.com/later");
  });

  it("超过 30 分钟会换新 visit，访客令牌保持不变", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "visit-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });

    await tracker.ensureVisit();
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    const visit = await tracker.ensureVisit();

    assert.equal(visit.visitor_token, "visitor-1");
    assert.equal(visit.visit_token, "visit-2");
    assert.equal(runtime.requests[1].url, "https://api.example.com/ahoy/visits");
    assert.equal(runtime.requests[1].body.visit_token, "visit-2");
  });

  it("page_view 带上端、路径和当次传入的推荐维度，空推荐码不传", async () => {
    await tracker.trackPageView({
      path: "pages/workbench/index",
      page_title: "工作台",
      referral_code: "AbCdEf",
      share_channel: "douyin",
      wx_scene: 1047
    });

    const eventRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/events"));
    assert.equal(eventRequest.body.events.length, 1);
    assert.equal(eventRequest.body.events[0].id, "event-1");
    assert.equal(eventRequest.body.events[0].name, "page_view");
    assert.deepEqual(eventRequest.body.events[0].properties, {
      product: "B_WEB",
      path: "pages/workbench/index",
      page_title: "工作台",
      referral_code: "AbCdEf",
      share_channel: "douyin",
      wx_scene: 1047
    });

    await tracker.trackPageLeave();
    await tracker.trackPageView({
      path: "pages/workbench/index",
      referral_code: "  ",
      share_channel: ""
    });
    const secondViewEvent = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events)
      .filter((event) => event.name === "page_view")
      .pop();
    assert.equal(secondViewEvent.properties.referral_code, undefined);
    assert.equal(secondViewEvent.properties.share_channel, undefined);
  });

  it("推荐码和分享渠道只在当次上报里传了才带上", async () => {
    await tracker.trackPageView({
      path: "/invite",
      referral_code: "AbCdEf",
      share_channel: "douyin",
      wx_scene: 1047
    });
    await tracker.trackPageLeave({
      path: "/invite",
      duration_ms: 1200,
      referral_code: "AbCdEf",
      share_channel: "douyin",
      wx_scene: 1047
    });
    await tracker.trackPageView({ path: "/home", wx_scene: 1047 });

    const eventRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events"));
    assert.equal(eventRequests[0].body.events[0].properties.referral_code, "AbCdEf");
    assert.equal(eventRequests[0].body.events[0].properties.share_channel, "douyin");
    assert.equal(eventRequests[1].body.events[0].properties.referral_code, "AbCdEf");
    assert.equal(eventRequests[1].body.events[0].properties.share_channel, "douyin");
    assert.equal(eventRequests[2].body.events[0].properties.referral_code, undefined);
    assert.equal(eventRequests[2].body.events[0].properties.share_channel, undefined);
    assert.equal(eventRequests[2].body.events[0].properties.wx_scene, 1047);
  });

  it("同一次访问里刷新 tracker 后，后续页面没传推荐码就不带", async () => {
    await tracker.trackPageView({
      path: "/invite",
      referral_code: "AbCdEf",
      share_channel: "douyin"
    });

    const nextTracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
    await nextTracker.trackPageView({ path: "/home" });

    const homeEvent = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events")).pop();
    assert.equal(homeEvent.body.events[0].properties.path, "/home");
    assert.equal(homeEvent.body.events[0].properties.referral_code, undefined);
    assert.equal(homeEvent.body.events[0].properties.share_channel, undefined);
  });

  it("换新 visit 后，落地页当次传入的推荐码和分享渠道会带上", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-1", "visit-2", "event-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
    await tracker.trackPageView({
      path: "/invite",
      referral_code: "AbCdEf",
      share_channel: "douyin"
    });
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    await tracker.trackPageView({
      path: "/home",
      referral_code: "AbCdEf",
      share_channel: "douyin"
    });

    const homeEvent = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events")).pop();
    assert.equal(homeEvent.body.visit_token, "visit-2");
    assert.equal(homeEvent.body.events[0].properties.referral_code, "AbCdEf");
    assert.equal(homeEvent.body.events[0].properties.share_channel, "douyin");
  });

  it("page_leave 缺少合法停留时长时不上报", async () => {
    await tracker.trackPageLeave({ path: "/home" });
    await tracker.trackPageLeave({ path: "/home", duration_ms: 1_800_001 });

    assert.equal(runtime.requests.filter((item) => item.url.endsWith("/ahoy/events")).length, 0);
  });

  it("进入页面后离开可以不传 duration_ms，由 tracker 计算停留", async () => {
    await tracker.trackPageView({ path: "/home", page_title: "首页" });
    runtime.setNow(Date.parse("2026-12-16T08:00:12+08:00"));
    await tracker.trackPageLeave();

    const leaveEvent = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events")).pop();
    assert.equal(leaveEvent.body.events[0].name, "page_leave");
    assert.equal(leaveEvent.body.events[0].properties.path, "/home");
    assert.equal(leaveEvent.body.events[0].properties.page_title, "首页");
    assert.equal(leaveEvent.body.events[0].properties.duration_ms, 12000);
  });

  it("同一页同一次停留重复离开只上报一次", async () => {
    await tracker.trackPageView({ path: "/home" });
    runtime.setNow(Date.parse("2026-12-16T08:00:05+08:00"));
    await tracker.trackPageLeave();
    await tracker.trackPageLeave();

    const leaveEvents = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events)
      .filter((event) => event.name === "page_leave");
    assert.equal(leaveEvents.length, 1);
    assert.equal(leaveEvents[0].properties.duration_ms, 5000);
  });

  it("进入下一页时自动给上一页补离开", async () => {
    await tracker.trackPageView({ path: "/invite", referral_code: "AbCdEf" });
    runtime.setNow(Date.parse("2026-12-16T08:00:08+08:00"));
    await tracker.trackPageView({ path: "/home" });

    const events = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events);
    assert.equal(events[0].name, "page_view");
    assert.equal(events[0].properties.path, "/invite");
    assert.equal(events[1].name, "page_leave");
    assert.equal(events[1].properties.path, "/invite");
    assert.equal(events[1].properties.duration_ms, 8000);
    assert.equal(events[1].properties.referral_code, "AbCdEf");
    assert.equal(events[2].name, "page_view");
    assert.equal(events[2].properties.path, "/home");
    assert.equal(events[2].properties.referral_code, undefined);
  });

  it("切到后台会离开当前页，回到前台再进入且不带推荐码", async () => {
    await tracker.trackPageView({
      path: "/invite",
      referral_code: "AbCdEf",
      share_channel: "douyin"
    });
    runtime.setNow(Date.parse("2026-12-16T08:00:09+08:00"));
    await tracker.handleBackgroundHide();
    runtime.setNow(Date.parse("2026-12-16T08:00:20+08:00"));
    await tracker.handleBackgroundShow();

    const events = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events);
    assert.equal(events.length, 3);
    assert.equal(events[1].name, "page_leave");
    assert.equal(events[1].properties.duration_ms, 9000);
    assert.equal(events[1].properties.referral_code, "AbCdEf");
    assert.equal(events[2].name, "page_view");
    assert.equal(events[2].properties.path, "/invite");
    assert.equal(events[2].properties.referral_code, undefined);
    assert.equal(events[2].properties.share_channel, undefined);
  });

  it("createWebTracker 在页面隐藏时离开当前页，回到前台再进入", async () => {
    const listeners = {};
    const previousDocument = global.document;
    const previousWindow = global.window;
    global.document = {
      readyState: "complete",
      visibilityState: "visible",
      addEventListener(eventName, handler) {
        listeners[eventName] = handler;
      }
    };
    global.window = {
      addEventListener(eventName, handler) {
        listeners[eventName] = handler;
      }
    };

    try {
      const webTracker = createWebTracker({
        apiBase: "https://api.example.com",
        product: "B_WEB",
        runtime
      });
      await webTracker.trackPageView({ path: "/home" });
      runtime.setNow(Date.parse("2026-12-16T08:00:04+08:00"));
      global.document.visibilityState = "hidden";
      listeners.visibilitychange();
      await webTracker.handleBackgroundHide();
      await webTracker.flush();

      const leaveEvent = runtime.requests
        .filter((item) => item.url.endsWith("/ahoy/events"))
        .flatMap((item) => item.body.events)
        .find((event) => event.name === "page_leave");
      assert.equal(leaveEvent.properties.duration_ms, 4000);

      global.document.visibilityState = "visible";
      listeners.visibilitychange();
      await webTracker.handleBackgroundShow();
      await webTracker.flush();

      const lastEvent = runtime.requests
        .filter((item) => item.url.endsWith("/ahoy/events"))
        .flatMap((item) => item.body.events)
        .pop();
      assert.equal(lastEvent.name, "page_view");
      assert.equal(lastEvent.properties.path, "/home");
    } finally {
      global.document = previousDocument;
      global.window = previousWindow;
    }
  });

  it("createMiniTracker 在 App 隐藏时离开当前页，回到前台再进入", async () => {
    const appHandlers = {};
    const wxApi = {
      onAppHide(handler) {
        appHandlers.hide = handler;
      },
      onAppShow(handler) {
        appHandlers.show = handler;
      }
    };
    runtime.bindPageLifecycle = function (handlers) {
      wxApi.onAppHide(handlers.onHide);
      wxApi.onAppShow(handlers.onShow);
    };

    const miniTracker = createMiniTracker({
      apiBase: "https://api.example.com",
      product: "C_MINI",
      runtime,
      wx: wxApi
    });
    await miniTracker.trackPageView({ path: "pages/workbench/index", wx_scene: 1047 });
    runtime.setNow(Date.parse("2026-12-16T08:00:06+08:00"));
    appHandlers.hide();
    await miniTracker.handleBackgroundHide();
    await miniTracker.flush();

    const leaveEvent = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events)
      .find((event) => event.name === "page_leave");
    assert.equal(leaveEvent.properties.path, "pages/workbench/index");
    assert.equal(leaveEvent.properties.duration_ms, 6000);
    assert.equal(leaveEvent.properties.wx_scene, 1047);

    appHandlers.show();
    await miniTracker.handleBackgroundShow();
    await miniTracker.flush();
    const lastEvent = runtime.requests
      .filter((item) => item.url.endsWith("/ahoy/events"))
      .flatMap((item) => item.body.events)
      .pop();
    assert.equal(lastEvent.name, "page_view");
    assert.equal(lastEvent.properties.path, "pages/workbench/index");
  });

  it("上报失败后重试仍使用同一个事件 id", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-retry"],
      requestImpl(payload, requestCount) {
        if (payload.url.endsWith("/ahoy/events") && requestCount === 2) {
          return Promise.reject(new Error("network"));
        }
        return Promise.resolve({ status: 200, body: {} });
      }
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await assert.rejects(() => tracker.trackPageView({ path: "/invite" }));
    await tracker.flush();

    const eventRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events"));
    assert.equal(eventRequests.length, 2);
    assert.equal(eventRequests[0].body.events[0].id, "event-retry");
    assert.equal(eventRequests[1].body.events[0].id, "event-retry");
  });

  it("登录后 associate 只传当前 visit_token，并带上业务请求头", async () => {
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      getAuthHeaders() {
        return { Token: "customer-token" };
      },
      runtime
    });
    await tracker.ensureVisit();
    await tracker.associate();

    const associateRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequest.url, "https://api.example.com/api/v1/ahoy/visits/associate");
    assert.equal(associateRequest.headers.Token, "customer-token");
    assert.deepEqual(associateRequest.body, { visit_token: "visit-1" });
  });

  it("C 端 associate 走 uapi 和 User-Token", async () => {
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_MINI",
      getAuthHeaders() {
        return { "User-Token": "user-token" };
      },
      runtime
    });

    await tracker.ensureVisit();
    await tracker.associate();

    const associateRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequest.url, "https://api.example.com/uapi/v1/ahoy/visits/associate");
    assert.equal(associateRequest.headers["User-Token"], "user-token");
  });

  it("getAuthToken 后 associate 按端补上请求头", async () => {
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_MINI",
      getAuthToken() {
        return "mini-customer-token";
      },
      runtime
    });

    await tracker.associate();

    const associateRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequest.headers.Token, "mini-customer-token");
  });

  it("associate 传入 getAuthToken 后按端补上请求头", async () => {
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_MINI",
      runtime
    });

    await tracker.associate(function () {
      return "mini-customer-token";
    });

    const associateRequest = runtime.requests.find((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequest.url, "https://api.example.com/b_mini/v1/ahoy/visits/associate");
    assert.equal(associateRequest.headers.Token, "mini-customer-token");
    assert.equal(runtime.getItem("ahoy_auth_token"), null);
  });

  it("换新 visit 时如果已登录会自动再关联一次", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "visit-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await tracker.associate(function () {
      return "user-token";
    });
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    await tracker.ensureVisit();

    const associateRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequests.length, 2);
    assert.equal(associateRequests[1].headers["User-Token"], "user-token");
    assert.equal(associateRequests[1].body.visit_token, "visit-2");
  });

  it("换新 visit 时从 getAuthToken 取当前登录令牌", async () => {
    let currentUserToken = "user-token-1";
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "visit-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      getAuthToken() {
        return currentUserToken;
      },
      runtime
    });

    await tracker.ensureVisit();
    currentUserToken = "user-token-2";
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    await tracker.ensureVisit();

    const associateRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequests.length, 2);
    assert.equal(associateRequests[0].headers["User-Token"], "user-token-1");
    assert.equal(associateRequests[1].headers["User-Token"], "user-token-2");
    assert.equal(associateRequests[1].body.visit_token, "visit-2");
    assert.equal(runtime.getItem("ahoy_auth_token"), null);
  });

  it("getAuthToken 为空时换新 visit 不再自动关联", async () => {
    let currentUserToken = "user-token";
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "visit-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      getAuthToken() {
        return currentUserToken;
      },
      runtime
    });

    await tracker.ensureVisit();
    currentUserToken = "";
    runtime.setNow(Date.parse("2026-12-16T08:31:00+08:00"));
    await tracker.ensureVisit();

    const associateRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits/associate"));
    assert.equal(associateRequests.length, 1);
    assert.equal(runtime.getItem("ahoy_visit_token"), "visit-2");
  });

  it("Web runtime 按官方 ahoy.js 读取落地页和 document.referrer", () => {
    const previousWindow = global.window;
    const previousDocument = global.document;
    global.window = {
      location: { href: "https://b.example.com/invite?referral_code=AbCdEf" },
      screen: { width: 390, height: 844 }
    };
    global.document = {
      cookie: "",
      cookieWrites: [],
      referrer: "https://www.douyin.com/"
    };
    Object.defineProperty(global.document, "cookie", {
      configurable: true,
      get() {
        return this._cookie || "";
      },
      set(value) {
        this.cookieWrites.push(value);
        this._cookie = value;
      }
    });

    try {
      const webRuntime = createWebRuntime();
      assert.deepEqual(webRuntime.getVisitContext(), {
        js: true,
        platform: "Web",
        landing_page: "https://b.example.com/invite?referral_code=AbCdEf",
        referrer: "https://www.douyin.com/",
        screen_width: 390,
        screen_height: 844
      });
      webRuntime.setItem("ahoy_visitor_token", "visitor-keep");
      webRuntime.setItem("ahoy_visit_token", "visit-keep");
      const cookieWrites = global.document.cookieWrites.join("\n");
      assert.match(cookieWrites, /ahoy_visitor_token=visitor-keep/);
      assert.match(cookieWrites, /Max-Age=63072000/);
      assert.match(cookieWrites, /Max-Age=1800/);
    } finally {
      global.window = previousWindow;
      global.document = previousDocument;
    }
  });

  it("小程序 runtime 没有浏览器来源地址，但会带上启动路径作为落地页", () => {
    const miniRuntime = createMiniRuntime({
      getStorageSync() { return null; },
      setStorageSync() {},
      removeStorageSync() {},
      request() {},
      getSystemInfoSync() {
        return {
          platform: "ios",
          system: "iOS 17.2",
          version: "8.0.49",
          screenWidth: 390,
          screenHeight: 844
        };
      },
      getAccountInfoSync() {
        return {
          miniProgram: { version: "1.4.0" }
        };
      },
      getEnterOptionsSync() {
        return {
          path: "pages/invite/index",
          query: { referral_code: "AbCdEf", share_channel: "douyin" }
        };
      }
    });

    assert.deepEqual(miniRuntime.getVisitContext(), {
      js: true,
      platform: "ios",
      os_version: "iOS 17.2",
      app_version: "1.4.0",
      screen_width: 390,
      screen_height: 844,
      landing_page: "/pages/invite/index?referral_code=AbCdEf&share_channel=douyin"
    });
  });

  it("小程序没有小程序版本时不把微信版本写入 app_version", () => {
    const miniRuntime = createMiniRuntime({
      getStorageSync() { return null; },
      setStorageSync() {},
      removeStorageSync() {},
      request() {},
      getSystemInfoSync() {
        return {
          platform: "ios",
          system: "iOS 17.2",
          version: "8.0.49",
          screenWidth: 390,
          screenHeight: 844
        };
      }
    });

    const visitContext = miniRuntime.getVisitContext();
    assert.equal(visitContext.app_version, undefined);
    assert.equal(visitContext.os_version, "iOS 17.2");
  });

  it("createMiniTracker 后立刻创建 Visit，落地页用启动路径", async () => {
    const wxApi = {
      store: {},
      requests: [],
      getStorageSync(key) { return this.store[key] || null; },
      setStorageSync(key, value) { this.store[key] = value; },
      removeStorageSync(key) { delete this.store[key]; },
      request(payload) {
        this.requests.push(payload);
        payload.success({ statusCode: 200, data: {} });
      },
      getSystemInfoSync() {
        return {
          platform: "ios",
          system: "iOS 17.2",
          version: "8.0.49",
          screenWidth: 390,
          screenHeight: 844
        };
      },
      getLaunchOptionsSync() {
        return {
          path: "pages/invite/index",
          query: { referral_code: "AbCdEf" }
        };
      }
    };
    const miniRuntime = createMiniRuntime(wxApi);

    const miniTracker = createMiniTracker({
      apiBase: "https://api.example.com",
      product: "C_MINI",
      runtime: miniRuntime
    });

    assert.equal(wxApi.requests.length, 1);
    assert.equal(wxApi.requests[0].url, "https://api.example.com/ahoy/visits");
    assert.equal(wxApi.requests[0].data.landing_page, "/pages/invite/index?referral_code=AbCdEf");
    await miniTracker.flush();
  });

  it("clearAuthToken 后 associate 不再带登录头", async () => {
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "B_WEB",
      runtime
    });
    await tracker.associate(function () {
      return "customer-token";
    });
    tracker.clearAuthToken();

    await assert.rejects(() => tracker.associate());
  });

  it("退出只清登录令牌，后续页面仍挂在原来的 visit", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-1", "event-2"]
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await tracker.trackPageView({ path: "/home" });
    await tracker.associate(function () {
      return "user-a-token";
    });
    tracker.clearAuthToken();
    await tracker.trackPageView({ path: "/orders" });

    const visitRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits"));
    const eventRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events"));
    assert.equal(runtime.getItem("ahoy_visit_token"), "visit-1");
    assert.equal(runtime.getItem("ahoy_visitor_token"), "visitor-1");
    assert.equal(visitRequests.length, 1);
    assert.equal(eventRequests[eventRequests.length - 1].body.visit_token, "visit-1");
  });

  it("同一用户退出后再登录，associate 仍用原来的 visit", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-1"],
      requestImpl(payload) {
        if (payload.url.endsWith("/ahoy/visits/associate")) {
          return { status: 200, body: { code: 200, status: true, data: { visit_token: payload.body.visit_token } } };
        }
        return { status: 200, body: {} };
      }
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await tracker.trackPageView({ path: "/home" });
    await tracker.associate(function () {
      return "user-a-token";
    });
    tracker.clearAuthToken();
    await tracker.associate(function () {
      return "user-a-token";
    });

    const associateRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits/associate"));
    const visitRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits"));
    assert.equal(associateRequests.length, 2);
    assert.equal(associateRequests[1].body.visit_token, "visit-1");
    assert.equal(visitRequests.length, 1);
    assert.equal(runtime.getItem("ahoy_visit_token"), "visit-1");
    assert.equal(runtime.getItem("ahoy_visitor_token"), "visitor-1");
  });

  it("换另一个用户登录时，已关联的 visit 会换成新 visit 再关联", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1", "event-1", "event-2", "visit-2", "event-3"],
      requestImpl(payload) {
        if (!payload.url.endsWith("/ahoy/visits/associate")) {
          return { status: 200, body: {} };
        }
        if (payload.body.visit_token === "visit-1" && payload.headers["User-Token"] === "user-b-token") {
          return { status: 200, body: { code: 600, status: false, msg: "访问已关联其他用户" } };
        }
        return { status: 200, body: { code: 200, status: true, data: { visit_token: payload.body.visit_token } } };
      }
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await tracker.trackPageView({
      path: "/invite",
      referral_code: "AbCdEf",
      share_channel: "douyin"
    });
    await tracker.associate(function () {
      return "user-a-token";
    });
    tracker.clearAuthToken();
    await tracker.associate(function () {
      return "user-b-token";
    });

    const associateRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits/associate"));
    const visitRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits"));
    const eventRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/events"));
    const leaveEvent = eventRequests.find((item) => item.body.events[0] && item.body.events[0].name === "page_leave");
    const lastPageView = eventRequests.filter((item) => item.body.events[0] && item.body.events[0].name === "page_view").pop();

    assert.equal(visitRequests.length, 2);
    assert.equal(runtime.getItem("ahoy_visitor_token"), "visitor-1");
    assert.equal(runtime.getItem("ahoy_visit_token"), "visit-2");
    assert.equal(associateRequests[associateRequests.length - 1].body.visit_token, "visit-2");
    assert.equal(associateRequests[associateRequests.length - 1].headers["User-Token"], "user-b-token");
    assert.equal(leaveEvent.body.visit_token, "visit-1");
    assert.equal(leaveEvent.body.events[0].properties.path, "/invite");
    assert.equal(lastPageView.body.visit_token, "visit-2");
    assert.equal(lastPageView.body.events[0].properties.path, "/invite");
    assert.equal(lastPageView.body.events[0].properties.referral_code, undefined);
    assert.equal(lastPageView.body.events[0].properties.share_channel, undefined);
  });

  it("associate 因访问不存在失败时不换 visit", async () => {
    runtime = createMemoryRuntime({
      uuids: ["visitor-1", "visit-1"],
      requestImpl(payload) {
        if (payload.url.endsWith("/ahoy/visits/associate")) {
          return { status: 200, body: { code: 600, status: false, msg: "访问不存在" } };
        }
        return { status: 200, body: {} };
      }
    });
    tracker = createTracker({
      apiBase: "https://api.example.com",
      product: "C_H5",
      runtime
    });

    await assert.rejects(() => tracker.associate(function () {
      return "user-a-token";
    }));

    const visitRequests = runtime.requests.filter((item) => item.url.endsWith("/ahoy/visits"));
    assert.equal(visitRequests.length, 1);
    assert.equal(runtime.getItem("ahoy_visit_token"), "visit-1");
  });
});
