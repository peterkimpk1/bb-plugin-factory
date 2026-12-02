// Pull requests as real links: only https URLs on github.com become anchors
// that open a new tab; a plain click stays the page's own, and every other
// click is the browser's.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { PrAnchor, isDesktopApp, isPlainClick, pullRequestHref } = await import("../src/ui/links.ts");

test("only an https URL on github.com becomes a link", () => {
  assert.equal(pullRequestHref("https://github.com/peterkimpk1/npi-manager/pull/2871"), "https://github.com/peterkimpk1/npi-manager/pull/2871");
  for (const url of [
    "http://github.com/peterkimpk1/npi-manager/pull/2871",
    "https://github.com.evil.example/x/y/pull/1",
    "https://gist.github.com/x/1",
    "https://user:pass@github.com/x/y/pull/1",
    "https://github.com:8443/x/y/pull/1",
    "javascript:alert(1)",
    "//github.com/x/y/pull/1",
    "not a url",
    "",
  ]) {
    assert.equal(pullRequestHref(url), null, url);
  }
});

test("a pull request renders as an anchor that opens a new tab; anything else as plain text", () => {
  const anchor = renderToStaticMarkup(createElement(PrAnchor, { url: "https://github.com/peterkimpk1/npi-manager/pull/2871", className: "chip", onPlainClick: () => {} }, "#2871"));
  assert.equal(anchor, '<a href="https://github.com/peterkimpk1/npi-manager/pull/2871" target="_blank" rel="noopener noreferrer" class="chip" data-pr-link="">#2871</a>');
  const plain = renderToStaticMarkup(createElement(PrAnchor, { url: "javascript:alert(1)", className: "chip", onPlainClick: () => {} }, "#1"));
  assert.equal(plain, '<span class="chip">#1</span>');
});

test("a plain click stays the page's; a modified, middle or right click is the browser's", () => {
  const anchor = PrAnchor({ url: "https://github.com/a/b/pull/7", onPlainClick: () => calls.push("plain"), children: "#7" });
  const calls = [];
  const click = (overrides) => {
    const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...overrides };
    anchor.props.onClick(event);
    return event.prevented;
  };
  assert.equal(click({}), true, "the page handles a plain click");
  assert.deepEqual(calls, ["plain"]);
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(click(modifier), false, JSON.stringify(modifier));
  }
  assert.deepEqual(calls, ["plain"], "only the plain click reached the page");
  assert.equal(isPlainClick({ button: 2, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), false);
});

test("the link menu is drawn only in BB's desktop app; a browser shows its own", () => {
  assert.equal(isDesktopApp("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 bb/1.4.0 Chrome/138.0 Electron/37.2.0 Safari/537.36"), true);
  assert.equal(isDesktopApp("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15"), false);
  assert.equal(isDesktopApp("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/138.0 Safari/537.36"), false);
});
