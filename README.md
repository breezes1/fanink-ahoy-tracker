# Ahoy Tracker

## 说明

各端统一埋点封装。业务只调下面的函数，不必自己拼 `/ahoy/visits`、`/ahoy/events`。

源码仓库是 [breezes1/fanink-ahoy-tracker](https://github.com/breezes1/fanink-ahoy-tracker)。npm 包名是 `fanink-ahoy-tracker`。

`apiBase` 填 API 主机根地址，不要带 `/uapi`、`/api`、`/b_mini`。tracker 会自己拼：

- `POST /ahoy/visits`
- `POST /ahoy/events`
- B Web 关联：`POST /api/v1/ahoy/visits/associate`，请求头 `Token`
- B 小程序关联：`POST /b_mini/v1/ahoy/visits/associate`，请求头 `Token`
- C 端关联：`POST /uapi/v1/ahoy/visits/associate`，请求头 `User-Token`

tracker 会自己维护访客令牌和访问令牌。登录 Token 不写入 cookie 或 Storage，只通过业务传入的 `getAuthToken` 读取：

- Web / H5：cookie 保存 `visitor_token` / `visit_token`，失败事件队列放在 localStorage。访客 cookie 有效期 2 年，visit cookie 有效期 30 分钟
- 小程序：Storage 保存访客令牌、访问令牌和失败队列

Visit 超过 30 分钟会换新。创建 Visit 时：

- Web 按官方 `ahoy.js`：页面就绪后立刻创建，落地页和 `document.referrer` 用创建 tracker 当时的地址，后面路由跳转不改这两项。请在应用入口、前端路由跳转之前创建
- 小程序启动后立刻创建，落地页用本次进入的 path 和 query，例如 `/pages/invite/index?referral_code=AbCdEf`。没有浏览器 `document.referrer`

事件上报优先用 `sendBeacon`。上次没发出去的事件会在下次创建或复用 Visit 时补发。

页面访问由业务调 `trackPageView`。进入下一页、切到后台、关页时，tracker 会给当前页补 `page_leave`，停留毫秒由 tracker 按前台时间计算。切后台算离开，回到前台再记一次进入。停留只算前台时间。同一页同一次停留只离开一次。

推荐码、分享渠道只在落地页第一次进入时传。切后台再回来的那次进入不带。后续页面不要传。微信场景值可以一直带。没有的键不要传空串。

创建 tracker 时传入 `getAuthToken`。Web 刷新、小程序冷启动后，回调要重新挂上，Visit 换新才能继续自动关联。

## 函数清单

| 函数 | 说明 |
|---|---|
| `createWebTracker({ apiBase, product, getAuthToken })` | 创建 Web / H5 tracker。`product` 用 `B_WEB` 或 `C_H5`。创建后会在页面就绪时建 Visit，并监听切后台、关页。传入 `getAuthToken` 后，已登录启动时会自动关联 |
| `createMiniTracker({ apiBase, product, wx, getAuthToken })` | 创建小程序 tracker。`product` 用 `B_MINI` 或 `C_MINI`。创建后会立刻建 Visit，并监听 App 前后台。传入 `getAuthToken` 后，已登录启动时会自动关联 |
| `trackPageView(properties)` | 每进入一个页面调一次。内部会创建或复用 Visit。若上一页还没离开，会先给上一页补离开。`path` 必带；落地页第一次进入把 `referral_code` / `share_channel` 一起传；小程序可带 `wx_scene` |
| `trackPageLeave(properties)` | 离开当前页。一般不用单独调；换页、切后台、关页时 tracker 会自动打。可以不传 `duration_ms`，由 tracker 计算。若自己传，范围仍是 0～1800000 |
| `getAuthToken()` | 返回当前业务 Token；未登录返回空。创建 tracker 时传入。登录、换 Token、换新 Visit 都从这里取 |
| `associate(getAuthToken)` | 把当前 Visit 关联到登录身份。登录成功后调一次。创建时已传入回调的，这里可以不传。创建时没传的，登录时再传入，tracker 会记住它。已登录又换了新 Visit 时，会再取一次当前 Token 并自动关联。若当前 Visit 已挂到其他用户，会自动换新 Visit 再关联，并给当前页补进入 |
| `clearAuthToken()` | 退出登录时清掉取 Token 的回调。不换 Visit，也不清访客令牌 |
| `flush()` | 补发队列里还没发出去的事件。小程序切后台时 tracker 会自动补发 |
| `ensureVisit()` | 创建或复用当前 Visit。一般不用单独调；创建 tracker、上报和关联时会自动执行 |

`createTracker` 是内部工厂，业务用 `createWebTracker` 或 `createMiniTracker`。

页面上报常用字段：

| 字段 | 说明 |
|---|---|
| `path` | 页面路径。Web / Vue 用路由 path，不要用 Hash 模式下的 `location.pathname` |
| `page_title` | 页面标题，可选 |
| `referrer_path` | 上一页路径，可选 |
| `duration_ms` | 停留毫秒。离开时可不传，tracker 按前台停留计算，最长 1800000 |
| `referral_code` | 推荐码，落地页第一次进入有则传 |
| `share_channel` | 分享渠道，落地页第一次进入有则传，取值不限制 |
| `wx_scene` | 微信启动场景值，小程序从 `options.scene` 读取 |

## 用例

### Web / H5

```js
const { createWebTracker } = require("fanink-ahoy-tracker");

const tracker = createWebTracker({
  apiBase: "https://your-api-host",
  product: "B_WEB", // C 端 H5 用 C_H5
  getAuthToken() {
    return currentCustomerToken || ""; // C 端返回当前 User-Token
  }
});

// 每进入一个页面调一次。落地页第一次进入有推荐码或分享渠道时，跟这次上报一起传
await tracker.trackPageView({
  path: location.pathname,
  page_title: document.title,
  referral_code: referralCode,
  share_channel: shareChannel
});
```

站内换到下一页时，再调一次 `trackPageView` 即可，上一页的离开由 tracker 补。切到后台或关页时，tracker 也会离开当前页。后续页面只传 `path`、`page_title` 等页面字段，不要再传推荐码和分享渠道。

### Vue Web

Vue 不影响上报协议。Visit 仍按一次打开计算，站内换页只多记进入和离开。在 `main.js` 里创建 tracker，赶在第一次路由跳转完成之前。写在某个页面的 `mounted` 里时，路由可能已经跳转过，落地页和 URL 上的参数会变成跳转后的地址。

```js
import { createApp, nextTick } from "vue";
import { createWebTracker } from "fanink-ahoy-tracker";
import App from "./App.vue";
import router from "./router";

const tracker = createWebTracker({
  apiBase: "https://your-api-host",
  product: "B_WEB",
  getAuthToken() {
    return currentCustomerToken || "";
  }
});

const app = createApp(App);
app.use(router);
app.mount("#app");

let isLanding = true;

function landingDimensions(route, landing) {
  if (!landing) return {};
  return {
    referral_code: route.query.referral_code,
    share_channel: route.query.share_channel
  };
}

router.afterEach((to, from) => {
  if (from.path) isLanding = false;

  nextTick(() => {
    tracker.trackPageView({
      path: to.path,
      page_title: document.title,
      referrer_path: from.path || undefined,
      ...landingDimensions(to, isLanding)
    });
  });
});
```

接入时注意：

- 页面进入挂在 `router.afterEach` 上。换页离开由 tracker 在下一次 `trackPageView` 时补。`keep-alive` 页面用 `onActivated` / `onDeactivated` 补进入和离开
- `path` 传 `to.path` 或 `to.fullPath`。Hash 模式地址是 `/#/invite`，`location.pathname` 经常一直是 `/`
- `page_title` 等 Vue 改完 `document.title` 再报
- Hash 模式如果把 query 写在 `#` 后面，服务端从落地页拆 UTM 时读不到。投放链接把 UTM 放在 `#` 前面，例如 `/?utm_source=douyin#/invite`
- Nuxt / SSR 只在浏览器端创建 tracker

### 小程序

```js
const { createMiniTracker } = require("fanink-ahoy-tracker");

const tracker = createMiniTracker({
  apiBase: "https://your-api-host",
  product: "C_MINI", // B 端小程序用 B_MINI
  getAuthToken() {
    return currentUserToken || ""; // B 端返回当前 Token
  }
});

let launchOptions = {};
let isLanding = true;

App({
  onShow(options) {
    launchOptions = options || {};
  }
});

Page({
  onShow() {
    const pageProperties = {
      path: this.route,
      wx_scene: launchOptions.scene
    };
    if (isLanding) {
      pageProperties.referral_code = launchOptions.query && launchOptions.query.referral_code;
      pageProperties.share_channel = launchOptions.query && launchOptions.query.share_channel;
      isLanding = false;
    }
    tracker.trackPageView(pageProperties);
  }
});
```

请在 `App` 启动时就创建 tracker。页面 `onShow` 调 `trackPageView`。切到别的页、切到后台时，tracker 会离开当前页；回到前台后，页面 `onShow` 再记一次进入。`app_version` 取小程序自己的版本，不是微信客户端版本。

### 登录与退出

`getAuthToken` 每次都读业务当前登录态。登录 Token 过期换新后，tracker 下次关联会自己取到新值，不用再通知一遍。

启动时如果已经登录，创建 tracker 时传入回调即可。第一次建 Visit 时会自动关联。

未登录先逛几个页面，再登录：登录前不用 `associate`。登录成功后调一次 `associate`。这段 Visit 里登录前的页面会一起挂到当前用户。创建时已经传入回调的：

```js
await tracker.associate();
```

创建时没传回调的，登录成功时再传入：

```js
await tracker.associate(function () {
  return currentCustomerToken || "";
});
```

启动时 Token 还没取到，第一次 Visit 会先按匿名创建。Token 就绪后再调一次 `associate`。

退出登录时清掉回调。访客令牌和当前 Visit 都留着，后面未登录继续逛仍算同一次打开。

```js
tracker.clearAuthToken();
```

同一用户退出后再登录：再调一次 `associate(getAuthToken)`。Visit 还在 30 分钟内就继续用原来的。

换另一个用户登录：再调一次 `associate(getAuthToken)`。当前 Visit 已经挂到上一个用户时，tracker 会换新 Visit 再关联，并给当前页补一次进入。新 Visit 的这次进入不带推荐码和分享渠道。访客令牌不变。

## 安装

```bash
npm install fanink-ahoy-tracker
```

也可以直接装 GitHub 仓库：

```bash
npm install breezes1/fanink-ahoy-tracker
```

## 发布

在本仓库根目录执行。发布前会先跑测试。

```bash
npm login
npm publish
```

升版本后再发：

```bash
npm version patch
npm publish
```

## 约定

- 事件名只用 `page_view` / `page_leave`
- `product` 必填：`B_WEB` / `B_MINI` / `C_MINI` / `C_H5`
- `apiBase` 用 API 主机根地址，不要带业务路径前缀
- B 端登录头是 `Token`，C 端登录头是 `User-Token`
- 不要传 `user_id` / `customer_id`
- Visit 的 `platform` 是系统平台：Web 为 `Web`，小程序为 `ios` / `android`。端差异看事件里的 `product`
- 屏幕宽高会随 Visit 上报，当前表结构不入库
- 一次前台停留对应一次进入和一次离开。同一页切出去再回来，算两段停留
- 取 Token 的回调只留在当前这次页面运行里。Web 刷新、小程序冷启动后，要在创建 tracker 时重新传入
