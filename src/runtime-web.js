"use strict";

const { createUuid } = require("./tracker");

function readCookie(name) {
  if (typeof document === "undefined") return null;
  const parts = document.cookie ? document.cookie.split("; ") : [];
  for (let index = 0; index < parts.length; index += 1) {
    const pair = parts[index].split("=");
    if (decodeURIComponent(pair[0]) === name) {
      return decodeURIComponent(pair.slice(1).join("="));
    }
  }
  return null;
}

const COOKIE_MAX_AGE_SECONDS = {
  ahoy_visitor_token: 2 * 365 * 24 * 60 * 60,
  ahoy_visit_token: 30 * 60,
  ahoy_visit_started_at: 30 * 60
};

function writeCookie(name, value) {
  if (typeof document === "undefined") return;
  let cookie = encodeURIComponent(name) + "=" + encodeURIComponent(value) + "; path=/; SameSite=Lax";
  if (COOKIE_MAX_AGE_SECONDS[name]) {
    cookie += "; Max-Age=" + COOKIE_MAX_AGE_SECONDS[name];
  }
  document.cookie = cookie;
}

function createWebRuntime() {
  return {
    now() {
      return Date.now();
    },
    uuid: createUuid,
    getVisitContext() {
      if (typeof window === "undefined" || typeof document === "undefined") {
        return {};
      }

      const context = { js: true, platform: "Web" };
      if (window.location && window.location.href) {
        context.landing_page = window.location.href;
      }
      if (window.screen) {
        context.screen_width = window.screen.width;
        context.screen_height = window.screen.height;
      }
      if (document.referrer && document.referrer.length > 0) {
        context.referrer = document.referrer;
      }
      return context;
    },
    getItem(key) {
      if (key === "ahoy_event_queue" && typeof localStorage !== "undefined") {
        return localStorage.getItem(key);
      }
      return readCookie(key);
    },
    setItem(key, value) {
      if (key === "ahoy_event_queue" && typeof localStorage !== "undefined") {
        localStorage.setItem(key, value);
        return;
      }
      writeCookie(key, value);
    },
    removeItem(key) {
      if (key === "ahoy_event_queue" && typeof localStorage !== "undefined") {
        localStorage.removeItem(key);
        return;
      }
      if (typeof document === "undefined") return;
      document.cookie = encodeURIComponent(key) + "=; path=/; Max-Age=0; SameSite=Lax";
    },
    sendBeacon(payload) {
      if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") {
        return false;
      }
      if (typeof FormData === "undefined") return false;

      const body = payload.body || {};
      const form = new FormData();
      form.append("visit_token", body.visit_token || "");
      form.append("visitor_token", body.visitor_token || "");
      form.append("events_json", JSON.stringify(body.events || []));
      return navigator.sendBeacon(payload.url, form);
    },
    async request(payload) {
      const response = await fetch(payload.url, {
        method: payload.method,
        headers: payload.headers,
        body: JSON.stringify(payload.body),
        credentials: "include"
      });
      let body = {};
      try {
        body = await response.json();
      } catch (error) {
        body = {};
      }
      if (!response.ok && response.status !== 429) {
        throw new Error("上报失败");
      }
      return { status: response.status, body: body };
    }
  };
}

module.exports = {
  createWebRuntime
};
