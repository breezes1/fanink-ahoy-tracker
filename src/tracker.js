"use strict";

const VISIT_DURATION_MS = 30 * 60 * 1000;
const MAX_EVENTS_PER_REQUEST = 10;
const DURATION_MAX_MS = 1800000;
const PROPERTY_KEYS = [
  "product",
  "path",
  "duration_ms",
  "referral_code",
  "share_channel",
  "wx_scene",
  "page_title",
  "referrer_path"
];
const PRODUCTS = ["B_WEB", "B_MINI", "C_MINI", "C_H5"];
const ASSOCIATE_PATHS = {
  B_WEB: "/api/v1/ahoy/visits/associate",
  B_MINI: "/b_mini/v1/ahoy/visits/associate",
  C_MINI: "/uapi/v1/ahoy/visits/associate",
  C_H5: "/uapi/v1/ahoy/visits/associate"
};

const STORAGE_KEYS = {
  visitorToken: "ahoy_visitor_token",
  visitToken: "ahoy_visit_token",
  visitStartedAt: "ahoy_visit_started_at",
  eventQueue: "ahoy_event_queue"
};

const AUTH_HEADER_NAMES = {
  B_WEB: "Token",
  B_MINI: "Token",
  C_MINI: "User-Token",
  C_H5: "User-Token"
};

function trimBase(apiBase) {
  return String(apiBase || "").replace(/\/$/, "");
}

function createUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function readQueue(runtime) {
  const raw = runtime.getItem(STORAGE_KEYS.eventQueue);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function writeQueue(runtime, queue) {
  runtime.setItem(STORAGE_KEYS.eventQueue, JSON.stringify(queue));
}

function visitBody(runtime, visitToken, visitorToken, visitContext) {
  const body = {
    visit_token: visitToken,
    visitor_token: visitorToken,
    js: true
  };
  const context = visitContext || (typeof runtime.getVisitContext === "function" ? (runtime.getVisitContext() || {}) : {});

  ["platform", "landing_page", "screen_width", "screen_height", "referrer", "app_version", "os_version"].forEach((key) => {
    const value = context[key];
    if (value === undefined || value === null || value === "") return;
    body[key] = value;
  });

  return body;
}

function eventPayload(event) {
  return {
    id: event.id,
    name: event.name,
    properties: event.properties,
    time: event.time,
    js: event.js !== false
  };
}

function cleanProperties(product, properties) {
  const cleaned = { product: product };
  PROPERTY_KEYS.forEach((key) => {
    if (key === "product") return;
    if (!Object.prototype.hasOwnProperty.call(properties, key)) return;

    let value = properties[key];
    if (value === undefined || value === null) return;
    if (typeof value === "string") value = value.trim();
    if ((key === "referral_code" || key === "share_channel") && value === "") return;

    if (key === "duration_ms" || key === "wx_scene") {
      const parsed = Number(value);
      if (!Number.isInteger(parsed)) return;
      value = parsed;
    }

    cleaned[key] = value;
  });
  return cleaned;
}

function createTracker(options) {
  const apiBase = trimBase(options.apiBase);
  const product = options.product;
  const associatePath = options.associatePath || ASSOCIATE_PATHS[product];
  const getAuthHeaders = options.getAuthHeaders || function () { return {}; };
  const runtime = options.runtime;
  // 当前取登录 Token 的回调。associate 传入后记住，clearAuthToken 清掉
  let authTokenGetter = typeof options.getAuthToken === "function" ? options.getAuthToken : null;
  // 第一次创建 Visit 时用 tracker 刚建好时记下的落地页，避免后面路由跳转改掉入口地址
  let pendingVisitContext = options.initialVisitContext || null;
  let ensureVisitPromise = null;
  // 当前前台停留的页面。离开后清空，同一次停留只打一次离开
  let currentPageStay = null;
  // 切到后台后记住页面，回到前台再记一次进入
  let resumePageProperties = null;
  let leavePagePromise = null;

  if (!apiBase) throw new Error("apiBase 不能为空");
  if (PRODUCTS.indexOf(product) === -1) throw new Error("product 不在约定端列表里");
  if (!runtime) throw new Error("runtime 不能为空");

  function persistVisit(visitorToken, visitToken, startedAt) {
    runtime.setItem(STORAGE_KEYS.visitorToken, visitorToken);
    runtime.setItem(STORAGE_KEYS.visitToken, visitToken);
    runtime.setItem(STORAGE_KEYS.visitStartedAt, String(startedAt));
  }

  async function postJson(path, body, headers) {
    return runtime.request({
      method: "POST",
      url: apiBase + path,
      headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
      body: body
    });
  }

  function rememberAuthTokenGetter(nextGetAuthToken) {
    if (typeof nextGetAuthToken === "function") {
      authTokenGetter = nextGetAuthToken;
    }
  }

  function readAuthToken() {
    if (typeof authTokenGetter !== "function") return null;
    const authToken = authTokenGetter();
    if (authToken == null) return null;
    return String(authToken).trim() || null;
  }

  function authHeaders() {
    const customHeaders = getAuthHeaders() || {};
    if (Object.keys(customHeaders).length > 0) return customHeaders;

    const authToken = readAuthToken();
    if (!authToken) return {};

    const headerName = AUTH_HEADER_NAMES[product];
    const headers = {};
    headers[headerName] = authToken;
    return headers;
  }

  function hasAuthHeaders() {
    return Object.keys(authHeaders()).length > 0;
  }

  // 退出登录时清掉取 Token 的回调。不换 Visit，也不清访客令牌
  function clearAuthToken() {
    authTokenGetter = null;
  }

  function readAssociateBody(response) {
    return response && response.body ? response.body : {};
  }

  // 业务壳 HTTP 多为 200，失败看 body.code / status
  function assertAssociateSucceeded(response) {
    const responseBody = readAssociateBody(response);
    const businessCode = Number(responseBody.code);
    const failed = responseBody.status === false
      || (responseBody.code != null && businessCode !== 200 && businessCode !== 201);
    if (!failed) return;

    const error = new Error(responseBody.msg || "关联失败");
    const message = String(responseBody.msg || "");
    if (businessCode === 600 && message.indexOf("已关联其他") !== -1) {
      error.code = "VISIT_TAKEN";
    }
    throw error;
  }

  async function associateVisit(visitToken) {
    if (!associatePath) throw new Error("当前端没有配置 associate 路径");

    const headers = authHeaders();
    if (Object.keys(headers).length === 0) {
      throw new Error("还没有登录令牌");
    }

    const response = await postJson(associatePath, { visit_token: visitToken }, headers);
    assertAssociateSucceeded(response);
    return response;
  }

  // 换账号时丢掉当前 visit，访客令牌继续留着
  function clearVisitSession() {
    if (typeof runtime.removeItem === "function") {
      runtime.removeItem(STORAGE_KEYS.visitToken);
      runtime.removeItem(STORAGE_KEYS.visitStartedAt);
      return;
    }
    runtime.setItem(STORAGE_KEYS.visitToken, "");
    runtime.setItem(STORAGE_KEYS.visitStartedAt, "");
  }

  async function sendEvents(body) {
    const payload = {
      method: "POST",
      url: apiBase + "/ahoy/events",
      headers: { "Content-Type": "application/json" },
      body: body
    };

    if (typeof runtime.sendBeacon === "function") {
      payload.beacon = true;
      if (runtime.sendBeacon(payload)) {
        return { status: 200, body: {} };
      }
    }

    return runtime.request(payload);
  }

  async function sendQueue() {
    let queue = readQueue(runtime);

    while (queue.length > 0) {
      const firstEvent = queue[0] || {};
      const visitToken = firstEvent.visit_token || runtime.getItem(STORAGE_KEYS.visitToken);
      const visitorToken = firstEvent.visitor_token || runtime.getItem(STORAGE_KEYS.visitorToken);
      const batch = [];

      while (
        queue.length > 0 &&
        batch.length < MAX_EVENTS_PER_REQUEST &&
        (queue[0].visit_token || visitToken) === visitToken
      ) {
        batch.push(queue.shift());
      }

      try {
        await sendEvents({
          visit_token: visitToken,
          visitor_token: visitorToken,
          events: batch.map(eventPayload)
        });
        writeQueue(runtime, queue);
      } catch (error) {
        writeQueue(runtime, batch.concat(queue));
        throw error;
      }
    }
  }

  function currentVisitContext() {
    if (pendingVisitContext) {
      const visitContext = pendingVisitContext;
      pendingVisitContext = null;
      return visitContext;
    }
    return typeof runtime.getVisitContext === "function" ? (runtime.getVisitContext() || {}) : {};
  }

  async function ensureVisit(ensureOptions) {
    if (ensureVisitPromise) return ensureVisitPromise;

    ensureVisitPromise = (async function () {
      let visitorToken = runtime.getItem(STORAGE_KEYS.visitorToken);
      let visitToken = runtime.getItem(STORAGE_KEYS.visitToken);
      const startedAt = Number(runtime.getItem(STORAGE_KEYS.visitStartedAt) || 0);
      const now = runtime.now();
      const visitExpired = !visitToken || !startedAt || now - startedAt >= VISIT_DURATION_MS;

      if (!visitorToken) visitorToken = runtime.uuid();

      if (visitExpired) {
        visitToken = runtime.uuid();
        persistVisit(visitorToken, visitToken, now);
        await postJson("/ahoy/visits", visitBody(runtime, visitToken, visitorToken, currentVisitContext()));
        // associate 自己会再关联，这里避免同一次调用打两次
        if (!(ensureOptions && ensureOptions.skipAssociate) && hasAuthHeaders()) {
          await associateVisit(visitToken);
        }
      } else {
        persistVisit(visitorToken, visitToken, startedAt);
        pendingVisitContext = null;
      }

      await sendQueue();

      return {
        visitor_token: visitorToken,
        visit_token: visitToken
      };
    })();

    try {
      return await ensureVisitPromise;
    } finally {
      ensureVisitPromise = null;
    }
  }

  async function enqueueEvent(name, properties) {
    const visit = await ensureVisit();
    const event = {
      id: runtime.uuid(),
      name: name,
      properties: cleanProperties(product, properties || {}),
      time: new Date(runtime.now()).toISOString(),
      js: true,
      visit_token: visit.visit_token,
      visitor_token: visit.visitor_token
    };
    const queue = readQueue(runtime);
    queue.push(event);
    writeQueue(runtime, queue);
    await sendQueue();
    return {
      visit: visit,
      event: event
    };
  }

  function copyPageProperties(properties) {
    const pageProperties = {};
    PROPERTY_KEYS.forEach((key) => {
      if (key === "product" || key === "duration_ms") return;
      if (!properties || !Object.prototype.hasOwnProperty.call(properties, key)) return;
      pageProperties[key] = properties[key];
    });
    return pageProperties;
  }

  // 切后台再回来只保留页面字段，推荐码和分享渠道不再带
  function resumePropertiesFromStay(pageProperties) {
    const resumeProperties = copyPageProperties(pageProperties);
    delete resumeProperties.referral_code;
    delete resumeProperties.share_channel;
    return resumeProperties;
  }

  function clampDurationMs(durationMs) {
    if (durationMs < 0) return 0;
    if (durationMs > DURATION_MAX_MS) return DURATION_MAX_MS;
    return durationMs;
  }

  function readExplicitDurationMs(properties) {
    if (!properties || !Object.prototype.hasOwnProperty.call(properties, "duration_ms") || properties.duration_ms == null) {
      return undefined;
    }
    const durationMs = Number(properties.duration_ms);
    if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > DURATION_MAX_MS) {
      return null;
    }
    return durationMs;
  }

  async function leaveCurrentPageStay(properties) {
    if (leavePagePromise) return leavePagePromise;
    if (!currentPageStay) return null;

    const pageStay = currentPageStay;
    currentPageStay = null;
    leavePagePromise = (async function () {
      const explicitDurationMs = readExplicitDurationMs(properties);
      if (explicitDurationMs === null) {
        currentPageStay = pageStay;
        return null;
      }

      const durationMs = explicitDurationMs === undefined
        ? clampDurationMs(runtime.now() - pageStay.enteredAt)
        : explicitDurationMs;
      const leaveProperties = Object.assign({}, pageStay.properties, properties || {}, {
        duration_ms: durationMs
      });
      return enqueueEvent("page_leave", leaveProperties);
    })();

    try {
      return await leavePagePromise;
    } finally {
      leavePagePromise = null;
    }
  }

  async function trackPageView(properties) {
    const pageProperties = properties || {};
    const nextPath = pageProperties.path;

    if (currentPageStay && currentPageStay.properties.path === nextPath) {
      return {
        visit: await ensureVisit(),
        skipped: true
      };
    }

    if (currentPageStay) {
      await leaveCurrentPageStay();
    }

    resumePageProperties = null;
    currentPageStay = {
      properties: copyPageProperties(pageProperties),
      enteredAt: runtime.now()
    };
    return enqueueEvent("page_view", pageProperties);
  }

  async function trackPageLeave(properties) {
    if (currentPageStay) {
      return leaveCurrentPageStay(properties);
    }

    const durationMs = readExplicitDurationMs(properties);
    if (durationMs === undefined || durationMs === null) {
      return null;
    }
    return enqueueEvent("page_leave", properties);
  }

  async function handleBackgroundHide() {
    if (currentPageStay) {
      resumePageProperties = resumePropertiesFromStay(currentPageStay.properties);
      await leaveCurrentPageStay();
      return;
    }
    await flush();
  }

  async function handleBackgroundShow() {
    if (!resumePageProperties || currentPageStay) return null;

    const pageProperties = resumePageProperties;
    resumePageProperties = null;
    return trackPageView(pageProperties);
  }

  async function flush() {
    await ensureVisit();
  }

  async function associate(nextGetAuthToken) {
    rememberAuthTokenGetter(nextGetAuthToken);
    const visit = await ensureVisit({ skipAssociate: true });
    try {
      return await associateVisit(visit.visit_token);
    } catch (error) {
      if (!error || error.code !== "VISIT_TAKEN") throw error;

      // 当前 Visit 已挂到别人身上，先离开当前页，再开一段新 Visit 给这次登录
      const pageStay = currentPageStay;
      if (pageStay) {
        await leaveCurrentPageStay();
      }
      clearVisitSession();
      const nextVisit = await ensureVisit();
      if (pageStay) {
        await trackPageView(resumePropertiesFromStay(pageStay.properties));
      }
      return {
        visit: nextVisit,
        switched: true
      };
    }
  }

  return {
    ensureVisit,
    clearAuthToken,
    trackPageView,
    trackPageLeave,
    associate,
    flush,
    handleBackgroundHide,
    handleBackgroundShow
  };
}

module.exports = {
  createTracker,
  createUuid,
  VISIT_DURATION_MS,
  DURATION_MAX_MS
};
