import test from "node:test";
import assert from "node:assert/strict";
import {
  MODERN_FIRST_DICTIONARY_SERVICE_IDS,
  hasMeaningfulDictionaryContent,
  normalizeWikiLangCode,
  renderDictionaryArticleHtml,
} from "./dictionaryEngine";

test("hasMeaningfulDictionaryContent rejects empty shells, hidden Urban templates, and Multitran audio stubs", () => {
  // WordReference empty shell
  const emptyWordRef = `<div><style>.rh_me{font-weight:bold}</style><div><div></div></div></div>`;
  assert.equal(hasMeaningfulDictionaryContent(emptyWordRef, "serendipity"), false);

  // Urban Dictionary broken hidden <section> template
  const hiddenUrban = `<div><style>.p-5{padding:1em}</style><div><section class="udh-rgroup" hidden><template><a href="#">item</a></template></section></div></div>`;
  assert.equal(hasMeaningfulDictionaryContent(hiddenUrban, "serendipity"), false);

  // Multitran audio-only stub
  const multitranStub = `<div><table><tr><td>House n This HTML5 player is not supported by your browser</td></tr></table></div>`;
  assert.equal(hasMeaningfulDictionaryContent(multitranStub, "house"), false);

  // Real dictionary article passes
  const realHtml = `<article><h2>serendipity</h2><p>The occurrence of finding valuable or agreeable things not sought for.</p></article>`;
  assert.equal(hasMeaningfulDictionaryContent(realHtml, "serendipity"), true);
});

test("MODERN_FIRST_DICTIONARY_SERVICE_IDS covers defunct/CAPTCHA legacy dictionary services", () => {
  for (const id of [10, 14, 18, 20, 22, 24]) {
    assert.equal(MODERN_FIRST_DICTIONARY_SERVICE_IDS.has(id), true);
  }
});

test("normalizeWikiLangCode maps BCP-47 and regional codes to Wikimedia subdomains", () => {
  assert.equal(normalizeWikiLangCode("pt-BR"), "pt");
  assert.equal(normalizeWikiLangCode("zh-CN"), "zh");
  assert.equal(normalizeWikiLangCode("cmn-Hant-TW"), "zh");
  assert.equal(normalizeWikiLangCode("iw"), "he");
  assert.equal(normalizeWikiLangCode("auto"), "en");
  assert.equal(normalizeWikiLangCode("es"), "es");
});

test("renderDictionaryArticleHtml builds structured HTML and escapes untrusted markup", () => {
  const html = renderDictionaryArticleHtml({
    word: "serendipity <script>alert(1)</script>",
    serviceName: "WordReference",
    sourceBadge: "WordReference · Live Dictionary",
    phonetic: "/ˌsɛɹ.ənˈdɪp.ɪ.ti/",
    bilingualGloss: "serendipidade",
    bilingualPairLabel: "EN → PT",
    meanings: [
      {
        partOfSpeech: "noun",
        languageLabel: "EN",
        items: [
          {
            definition: "An unsought, unintended, and/or unexpected discovery.",
            example: "Finding that rare book was pure serendipity.",
            synonyms: ["fluke", "happy accident"],
          },
        ],
      },
    ],
    searchSnippets: [
      {
        title: "Serendipity (film)",
        snippet: "A 2001 romantic comedy film.",
        url: "https://en.wikipedia.org/wiki/Serendipity_(film)",
      },
    ],
  });

  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes("/ˌsɛɹ.ənˈdɪp.ɪ.ti/"), true);
  assert.equal(html.includes("serendipidade"), true);
  assert.equal(html.includes("EN → PT"), true);
  assert.equal(html.includes("happy accident"), true);
  assert.equal(html.includes("Serendipity (film)"), true);
});
