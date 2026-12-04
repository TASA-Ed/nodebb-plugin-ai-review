import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeRequire } from "./helpers.js";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nodebb = process.env.NODEBB_ROOT || path.resolve(__dirname, "../../nodebb");
const manifest: { languages: string } = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../plugin.json"), "utf8")
);

async function renderer(
  t: TestContext,
  template = "ai-review/review",
  language = "zh-CN"
): Promise<((data: Record<string, unknown>) => Promise<string>) | null> {
  const modulePath = path.join(nodebb, "node_modules/benchpressjs");
  if (!fs.existsSync(modulePath)) {
    t.skip("Set NODEBB_ROOT to an installed NodeBB for template integration");
    return null;
  }
  const benchpress = nativeRequire(modulePath) as {
    compileRender(source: string, data: Record<string, unknown>): Promise<string>;
  };
  const utils = nativeRequire(path.join(nodebb, "src/utils"));
  const translator = nativeRequire(path.join(nodebb, "public/src/modules/translator.common"))(
    utils,
    async () => ({})
  );
  nativeRequire(path.join(nodebb, "public/src/modules/helpers.common"))(
    utils,
    benchpress,
    translator,
    ""
  ).register();
  const dictionary: Record<string, string> = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "..", manifest.languages, language, "ai-review.json"),
      "utf8"
    )
  );
  const source = fs.readFileSync(path.join(__dirname, `../templates/${template}.tpl`), "utf8");
  return (data: Record<string, unknown>) =>
    benchpress.compileRender(source, { ...data, _i18n: { "ai-review": dictionary } });
}

test("rollback availability follows root history setting inside each pending card", async (t) => {
  const render = await renderer(t);
  if (!render) return;
  const items = [
    {
      itemType: "edit",
      isEdit: true,
      pid: 42,
      targetId: "42",
      cardId: "edit-42",
      revision: "review",
      reasons: []
    }
  ];
  for (const historyEnabled of [false, true]) {
    const html: string = await render({ historyEnabled, items, page: 1, pageCount: 1 });
    const button: string | undefined = html.match(/<button[^>]+data-action="rollback"[^>]*>/)?.[0];
    assert.ok(button);
    assert.equal(button.includes("disabled"), !historyEnabled);
  }
});

test("pending snapshots, reasons, titles and revision attributes never inject HTML", async (t) => {
  const render = await renderer(t);
  if (!render) return;
  const attack = '"><img src=x onerror=alert(1)>';
  const html = await render({
    historyEnabled: true,
    page: 1,
    pageCount: 1,
    items: [
      {
        itemType: "edit",
        isEdit: true,
        pid: 42,
        targetId: "42",
        cardId: "edit-42",
        title: attack,
        revision: attack,
        content: "<script>alert(1)</script>",
        reasons: [{ text: attack }],
        postUrl: "/post/42"
      }
    ]
  });
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /data-revision="&quot;&gt;&lt;img/);
});

test("native tx renders both pages in the selected language, including nested actions and accessible labels", async (t) => {
  for (const language of ["zh-CN", "en-GB"]) {
    const dictionary: Record<string, string> = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, "..", manifest.languages, language, "ai-review.json"),
        "utf8"
      )
    );
    for (const template of ["admin/plugins/ai-review", "ai-review/review"]) {
      const render = await renderer(t, template, language);
      if (!render) return;
      for (const populated of [false, true]) {
        const html = await render({
          historyEnabled: populated,
          isAdmin: true,
          saved: true,
          settings: {
            apiKeyConfigured: populated,
            suspiciousEditAction: populated ? "rollback" : "keep",
            suspiciousProfileAction: populated ? "rollback" : "keep"
          },
          stats: {},
          config: {},
          page: 2,
          pageCount: 3,
          previous: "/previous",
          next: "/next",
          filters: [
            { type: "all", active: true, url: "/ai-review", isAll: true },
            { type: "edit", active: false, url: "/ai-review?type=edit", isEdit: true },
            { type: "aboutme", active: false, url: "/ai-review?type=aboutme", isAboutMe: true },
            {
              type: "signature",
              active: false,
              url: "/ai-review?type=signature",
              isSignature: true
            }
          ],
          items: populated
            ? [
                {
                  itemType: "edit",
                  isEdit: true,
                  pid: 42,
                  targetId: "42",
                  cardId: "edit-42",
                  rolledBack: true,
                  reasons: []
                },
                {
                  itemType: "aboutme",
                  isAboutMe: true,
                  isProfile: true,
                  uid: 9,
                  username: "alice",
                  userUrl: "/user/alice",
                  targetId: "9",
                  cardId: "aboutme-9",
                  content: "bio",
                  reasons: []
                },
                {
                  itemType: "signature",
                  isSignature: true,
                  isProfile: true,
                  uid: 10,
                  username: "bob",
                  userUrl: "/user/bob",
                  targetId: "10",
                  cardId: "signature-10",
                  content: "sig",
                  reasons: []
                }
              ]
            : [],
          audit: {
            items: populated ? [{ pid: 42, reasons: [] }] : [],
            page: 2,
            pageCount: 3,
            previous: "/previous",
            next: "/next"
          }
        });
        assert.doesNotMatch(
          html,
          /ai-review:/,
          `${language} ${template} must not expose unresolved translation keys`
        );
        const heading = template.startsWith("admin/")
          ? dictionary.title
          : dictionary["pending-reviews"];
        assert.ok(html.includes(`>${heading}</h1>`));
        const label = template.startsWith("admin/")
          ? dictionary["audit-pagination"]
          : dictionary.moderation;
        assert.ok(html.includes(`aria-label="${label}"`));
        if (populated && template === "ai-review/review") {
          assert.ok(html.includes(`data-action="approve">${dictionary.approve}</button>`));
          assert.ok(html.includes(`data-action="clear">${dictionary["clear-field"]}</button>`));
          assert.ok(html.includes(`aria-current="page"`));
        }
      }
    }
  }
});

test("review stale banner does not combine hidden with Bootstrap d-flex and plugin.json maps client module", async (t) => {
  const plugin = JSON.parse(fs.readFileSync(path.join(__dirname, "../plugin.json"), "utf8")) as {
    modules: Record<string, string>;
  };
  assert.equal(plugin.modules["../client/ai-review/review.js"], "build/review.js");
  assert.equal(plugin.modules["../client/ai-review/edits.js"], undefined);
  assert.equal(plugin.modules["../forum/ai-review/edits.js"], undefined);
  const render = await renderer(t, "ai-review/review", "zh-CN");
  if (!render) return;
  const html = await render({ historyEnabled: true, items: [], page: 1, pageCount: 1 });
  const staleTag = html.match(/<div[^>]+data-stale[^>]*>/)?.[0];
  assert.ok(staleTag);
  assert.ok(staleTag.includes("hidden"));
  assert.equal(staleTag.includes("d-flex"), false);
});
