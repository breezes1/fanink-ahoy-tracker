"use strict";

const { createUuid } = require("./tracker");

function readEnterOptions(wx) {
  try {
    if (typeof wx.getEnterOptionsSync === "function") {
      const enterOptions = wx.getEnterOptionsSync();
      if (enterOptions && enterOptions.path) return enterOptions;
    }
  } catch (error) {
    // 继续尝试冷启动参数
  }

  try {
    if (typeof wx.getLaunchOptionsSync === "function") {
      return wx.getLaunchOptionsSync() || {};
    }
  } catch (error) {
    return {};
  }

  return {};
}

function landingPageFromOptions(options) {
  if (!options || !options.path) return "";

  const path = String(options.path);
  const normalizedPath = path.charAt(0) === "/" ? path : "/" + path;
  const query = options.query || {};
  const queryKeys = Object.keys(query).filter((key) => {
    const value = query[key];
    return value !== undefined && value !== null && value !== "";
  });
  if (queryKeys.length === 0) return normalizedPath;

  const queryString = queryKeys.map((key) => {
    return encodeURIComponent(key) + "=" + encodeURIComponent(String(query[key]));
  }).join("&");
  return normalizedPath + "?" + queryString;
}

function createMiniRuntime(wxApi) {
  const wx = wxApi || (typeof globalThis !== "undefined" ? globalThis.wx : null);
  if (!wx) throw new Error("小程序环境缺少 wx");

  return {
    now() {
      return Date.now();
    },
    uuid: createUuid,
    getVisitContext() {
      const context = { js: true, platform: "Mini" };
      const landingPage = landingPageFromOptions(readEnterOptions(wx));
      if (landingPage) context.landing_page = landingPage;

      if (typeof wx.getSystemInfoSync !== "function") return context;

      try {
        const systemInfo = wx.getSystemInfoSync() || {};
        if (systemInfo.platform) context.platform = systemInfo.platform;
        if (systemInfo.system) context.os_version = systemInfo.system;
        if (systemInfo.screenWidth) context.screen_width = systemInfo.screenWidth;
        if (systemInfo.screenHeight) context.screen_height = systemInfo.screenHeight;
      } catch (error) {
        return context;
      }

      if (typeof wx.getAccountInfoSync === "function") {
        try {
          const accountInfo = wx.getAccountInfoSync() || {};
          const miniProgram = accountInfo.miniProgram || {};
          if (miniProgram.version) context.app_version = miniProgram.version;
        } catch (error) {
          return context;
        }
      }

      return context;
    },
    getItem(key) {
      const value = wx.getStorageSync(key);
      return value === "" || value === undefined ? null : value;
    },
    setItem(key, value) {
      wx.setStorageSync(key, value);
    },
    removeItem(key) {
      wx.removeStorageSync(key);
    },
    request(payload) {
      return new Promise((resolve, reject) => {
        wx.request({
          url: payload.url,
          method: payload.method,
          header: payload.headers,
          data: payload.body,
          success(response) {
            resolve({
              status: response.statusCode,
              body: response.data || {}
            });
          },
          fail(error) {
            reject(error);
          }
        });
      });
    },
    bindPageLifecycle(handlers) {
      if (typeof wx.onAppHide === "function") wx.onAppHide(handlers.onHide);
      if (typeof wx.onAppShow === "function") wx.onAppShow(handlers.onShow);
    }
  };
}

module.exports = {
  createMiniRuntime
};
