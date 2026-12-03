import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GoogleFreeHealthManager,
  inspectGoogleFreeResponse,
  sanitizeGoogleDomainSuffix,
} from "./googleFreeHealth";

describe("GoogleFreeHealthManager & CAPTCHA/Bypass Detection", () => {
  it("sanitizes Google domain suffixes safely", () => {
    assert.equal(sanitizeGoogleDomainSuffix("com"), "com");
    assert.equal(sanitizeGoogleDomainSuffix("com.br"), "com.br");
    assert.equal(sanitizeGoogleDomainSuffix("co.jp"), "co.jp");
    assert.equal(sanitizeGoogleDomainSuffix("evil.com/path?x=1"), "com");
    assert.equal(sanitizeGoogleDomainSuffix(""), "com");
  });

  it("detects valid JSON translations vs silent HTML CAPTCHA walls and 429s", () => {
    const okSingle = inspectGoogleFreeResponse({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify([[["Olá mundo", "Hello world", null, null, 10]], null, "en"]),
    });
    assert.equal(okSingle.ok, true);
    assert.equal(okSingle.isCaptchaOrBlocked, false);
    assert.equal(okSingle.translatedText, "Olá mundo");

    const okClients5 = inspectGoogleFreeResponse({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([["Olá", "en"]]),
    });
    assert.equal(okClients5.ok, true);
    assert.equal(okClients5.translatedText, "Olá");

    const captchaHtml = inspectGoogleFreeResponse({
      status: 200,
      contentType: "text/html; charset=UTF-8",
      body: "<!DOCTYPE html><html><body>Our systems have detected unusual traffic from your computer network. sorry/index</body></html>",
    });
    assert.equal(captchaHtml.ok, false);
    assert.equal(captchaHtml.isCaptchaOrBlocked, true);

    const rateLimited = inspectGoogleFreeResponse({
      status: 429,
      contentType: "text/plain",
      body: "Too Many Requests",
    });
    assert.equal(rateLimited.ok, false);
    assert.equal(rateLimited.isCaptchaOrBlocked, true);
  });

  it("fails over across mirrors and activates automatic bypass when all mirrors are blocked, then recovers after cooldown", async () => {
    let clock = 100_000;
    const manager = new GoogleFreeHealthManager({ now: () => clock });

    // Probe 1: primary returns CAPTCHA HTML, second mirror succeeds cleanly -> healthy via mirror 2!
    const snap1 = await manager.probe({
      now: () => clock,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("translate.googleapis.com")) {
          return new Response("<html>unusual traffic sorry/index</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        return new Response(JSON.stringify([[["ok", "ok"]]]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    assert.equal(snap1.bypassActive, false);
    assert.equal(snap1.activeMirrorHost, "translate.google.com");
    assert.equal(snap1.status, "healthy");

    // Probe 2: all mirrors return 429 with Retry-After: 45 -> bypass activates immediately
    const snap2 = await manager.probe({
      now: () => clock,
      fetchImpl: async () =>
        new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "45" },
        }),
    });

    assert.equal(snap2.bypassActive, true);
    assert.equal(snap2.status, "bypassed");
    assert.ok(snap2.bypassUntil && snap2.bypassUntil >= clock + 45_000);
    assert.equal(manager.shouldBypass("com", () => clock).bypass, true);

    // Advance clock past cooldown -> half-open recovery allowed
    clock += 65_000;
    const afterCooldown = manager.shouldBypass("com", () => clock);
    assert.equal(afterCooldown.bypass, false);
    assert.ok(afterCooldown.recommendedHost !== null);
  });

  it("supports manual bypass activation and explicit clearBypass", () => {
    let clock = 200_000;
    const manager = new GoogleFreeHealthManager({ now: () => clock });
    manager.setManualBypass(90_000, "Manutenção manual");
    const d1 = manager.shouldBypass("com", () => clock);
    assert.equal(d1.bypass, true);
    assert.equal(d1.reason, "Manutenção manual");

    manager.clearBypass();
    const d2 = manager.shouldBypass("com", () => clock);
    assert.equal(d2.bypass, false);
  });
});
