"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("发布源码兼容 Webpack 4", function () {
  it("src 里不用数字分隔符", function () {
    const srcDirectory = path.join(__dirname, "../src");
    const sourceFileNames = fs.readdirSync(srcDirectory).filter(function (fileName) {
      return fileName.endsWith(".js");
    });

    sourceFileNames.forEach(function (fileName) {
      const source = fs.readFileSync(path.join(srcDirectory, fileName), "utf8");
      assert.equal(
        /[0-9]_[0-9]/.test(source),
        false,
        fileName + " 含有数字分隔符，Webpack 4 解析不了"
      );
    });
  });
});
