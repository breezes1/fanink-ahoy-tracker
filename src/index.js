"use strict";

const { createTracker } = require("./tracker");
const { createWebRuntime } = require("./runtime-web");
const { createMiniRuntime } = require("./runtime-mini");

function startVisit(tracker) {
  tracker.ensureVisit().catch(function () {});
}

// Web 按官方 ahoy.js：页面就绪后再建 Visit
function startWhenDocumentReady(tracker) {
  if (typeof document === "undefined") {
    startVisit(tracker);
    return;
  }
  if (document.readyState === "interactive" || document.readyState === "complete") {
    startVisit(tracker);
    return;
  }
  document.addEventListener("DOMContentLoaded", function () {
    startVisit(tracker);
  });
}

function bindPageLifecycle(tracker, bindLifecycle) {
  if (typeof bindLifecycle !== "function") return;

  bindLifecycle({
    onHide() {
      tracker.handleBackgroundHide().catch(function () {});
    },
    onShow() {
      tracker.handleBackgroundShow().catch(function () {});
    }
  });
}

// Web 切后台、关页时离开当前页，回到前台再记进入
function bindWebPageLifecycle(tracker) {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      tracker.handleBackgroundHide().catch(function () {});
      return;
    }
    if (document.visibilityState === "visible") {
      tracker.handleBackgroundShow().catch(function () {});
    }
  });

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", function () {
      tracker.handleBackgroundHide().catch(function () {});
    });
    window.addEventListener("pageshow", function () {
      tracker.handleBackgroundShow().catch(function () {});
    });
  }
}

function bindMiniPageLifecycle(tracker, wxApi, runtime) {
  if (runtime && typeof runtime.bindPageLifecycle === "function") {
    bindPageLifecycle(tracker, runtime.bindPageLifecycle.bind(runtime));
    return;
  }
  if (!wxApi) return;

  bindPageLifecycle(tracker, function (handlers) {
    if (typeof wxApi.onAppHide === "function") wxApi.onAppHide(handlers.onHide);
    if (typeof wxApi.onAppShow === "function") wxApi.onAppShow(handlers.onShow);
  });
}

function createWebTracker(options) {
  const runtime = options.runtime || createWebRuntime();
  const initialVisitContext = typeof runtime.getVisitContext === "function" ? (runtime.getVisitContext() || {}) : {};
  const tracker = createTracker(Object.assign({}, options, {
    runtime: runtime,
    initialVisitContext: initialVisitContext
  }));
  startWhenDocumentReady(tracker);
  bindWebPageLifecycle(tracker);
  return tracker;
}

function createMiniTracker(options) {
  const runtime = options.runtime || createMiniRuntime(options.wx);
  const initialVisitContext = typeof runtime.getVisitContext === "function" ? (runtime.getVisitContext() || {}) : {};
  const tracker = createTracker(Object.assign({}, options, {
    runtime: runtime,
    initialVisitContext: initialVisitContext
  }));
  startVisit(tracker);
  bindMiniPageLifecycle(tracker, options.wx, runtime);
  return tracker;
}

module.exports = {
  createTracker,
  createWebTracker,
  createMiniTracker
};
