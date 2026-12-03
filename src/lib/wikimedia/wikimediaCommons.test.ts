import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAttributionText,
  buildWikimediaApiUrl,
  buildWikimediaSearchQuery,
  classifyCommonsMediaKind,
  cleanCommonsTitle,
  extractFirstSafeHref,
  formatFileSize,
  parseWikimediaApiResponse,
  sanitizeExternalHttpsUrl,
  stripHtmlToPlainText,
} from "./wikimediaCommons";

test("wikimediaCommons — strips untrusted HTML, scripts, and decodes entities safely", () => {
  const dirty =
    '<div class="fn"><a href="https://commons.wikimedia.org/wiki/User:Jane">Jane &amp; Doe</a><script>alert(1)</script><img src=x onerror=alert(2)> &mdash; 2026</div>';
  assert.equal(stripHtmlToPlainText(dirty), "Jane & Doe — 2026");
  assert.equal(extractFirstSafeHref(dirty), "https://commons.wikimedia.org/wiki/User:Jane");
  assert.equal(extractFirstSafeHref('<a href="javascript:alert(1)">bad</a>'), null);
  assert.equal(extractFirstSafeHref('<a href="data:text/html,evil">bad</a>'), null);
});

test("wikimediaCommons — enforces strict HTTPS URL allowlisting for media & licenses", () => {
  const mediaHosts = new Set([
    "upload.wikimedia.org",
    "thumb.wikimedia.org",
    "commons.wikimedia.org",
  ]);
  assert.equal(
    sanitizeExternalHttpsUrl(
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Foo.svg/640px-Foo.svg.png",
      mediaHosts
    ),
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Foo.svg/640px-Foo.svg.png"
  );
  assert.equal(
    sanitizeExternalHttpsUrl("https://evil.example.com/spoof.png", mediaHosts),
    null
  );
  assert.equal(sanitizeExternalHttpsUrl("javascript:alert(1)"), null);
  assert.equal(
    sanitizeExternalHttpsUrl("http://creativecommons.org/licenses/by-sa/4.0"),
    "https://creativecommons.org/licenses/by-sa/4.0"
  );
});

test("wikimediaCommons — builds CirrusSearch queries for all, photos, and diagrams filters", () => {
  assert.equal(
    buildWikimediaSearchQuery("Mount Fuji", "all"),
    "filetype:bitmap|drawing Mount Fuji"
  );
  assert.equal(
    buildWikimediaSearchQuery("Mount Fuji", "photos"),
    "filetype:bitmap -filemime:image/svg+xml Mount Fuji"
  );
  assert.equal(
    buildWikimediaSearchQuery("solar system", "diagrams"),
    "filetype:drawing solar system"
  );

  const built = buildWikimediaApiUrl({
    query: "kintsugi",
    filter: "photos",
    sort: "newest",
    offset: 24,
    limit: 24,
  });
  const parsed = new URL(built.url);
  assert.equal(parsed.origin, "https://commons.wikimedia.org");
  assert.equal(parsed.searchParams.get("gsrnamespace"), "6");
  assert.equal(parsed.searchParams.get("gsroffset"), "24");
  assert.equal(parsed.searchParams.get("gsrsort"), "create_timestamp_desc");
  assert.equal(parsed.searchParams.get("srinfo"), "totalhits");
});

test("wikimediaCommons — classifies photos vs diagrams accurately and parses formatversion=2 responses", () => {
  assert.equal(
    classifyCommonsMediaKind({
      mime: "image/svg+xml",
      mediaType: "DRAWING",
      title: "Solar System",
      categories: [],
      description: "",
    }),
    "diagram"
  );
  assert.equal(
    classifyCommonsMediaKind({
      mime: "image/jpeg",
      mediaType: "BITMAP",
      title: "Mount Fuji at sunset",
      categories: ["Photographs of Mount Fuji"],
      description: "Taken from Lake Kawaguchi",
    }),
    "photo"
  );
  assert.equal(
    classifyCommonsMediaKind({
      mime: "image/png",
      mediaType: "BITMAP",
      title: "Human heart anatomy diagram",
      categories: ["Anatomical diagrams"],
      description: "Cross-section diagram",
    }),
    "diagram"
  );

  assert.equal(cleanCommonsTitle("File:Mount_Fuji_from_Hakone.jpg"), "Mount Fuji from Hakone");
  assert.equal(formatFileSize(1_572_864), "1.50 MB");

  const samplePayload = {
    continue: { gsroffset: 24, continue: "gsroffset||" },
    query: {
      searchinfo: { totalhits: 320 },
      pages: [
        {
          pageid: 200,
          index: 2,
          title: "File:Solar_System_Diagram.svg",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/wikipedia/commons/a/a1/Solar_System_Diagram.svg",
              thumburl:
                "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Solar_System_Diagram.svg/640px-Solar_System_Diagram.svg.png",
              descriptionurl: "https://commons.wikimedia.org/wiki/File:Solar_System_Diagram.svg",
              width: 1200,
              height: 800,
              thumbwidth: 640,
              thumbheight: 427,
              size: 98_400,
              mime: "image/svg+xml",
              mediatype: "DRAWING",
              extmetadata: {
                ObjectName: { value: "Solar System Diagram" },
                ImageDescription: { value: "<p>Vector diagram of <b>planets</b>.</p>" },
                Artist: {
                  value: '<a href="//commons.wikimedia.org/wiki/User:AstroArt">AstroArt</a>',
                },
                LicenseShortName: { value: "CC BY-SA 4.0" },
                LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
                AttributionRequired: { value: "true" },
                Categories: { value: "Solar System diagrams|SVG diagrams" },
              },
            },
          ],
        },
        {
          pageid: 100,
          index: 1,
          title: "File:Earth_from_Space.jpg",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/wikipedia/commons/b/b2/Earth_from_Space.jpg",
              thumburl:
                "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Earth_from_Space.jpg/640px-Earth_from_Space.jpg",
              descriptionurl: "https://commons.wikimedia.org/wiki/File:Earth_from_Space.jpg",
              width: 3000,
              height: 2000,
              thumbwidth: 640,
              thumbheight: 427,
              size: 2_400_000,
              mime: "image/jpeg",
              mediatype: "BITMAP",
              extmetadata: {
                Artist: { value: "NASA" },
                LicenseShortName: { value: "Public domain" },
                AttributionRequired: { value: "false" },
              },
            },
          ],
        },
        {
          // Non-image media (audio) must be excluded automatically
          pageid: 300,
          index: 3,
          title: "File:Pronunciation.ogg",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/wikipedia/commons/c/c3/Pronunciation.ogg",
              mime: "application/ogg",
              mediatype: "AUDIO",
            },
          ],
        },
      ],
    },
  };

  const result = parseWikimediaApiResponse(samplePayload, {
    query: "solar system",
    effectiveSearch: "filetype:bitmap|drawing solar system",
    filter: "all",
    sort: "relevance",
    offset: 0,
    limit: 24,
  });

  assert.equal(result.items.length, 2);
  // Sorted strictly by CirrusSearch index (1 before 2)
  assert.equal(result.items[0].pageId, 100);
  assert.equal(result.items[0].kind, "photo");
  assert.equal(result.items[0].attributionRequired, false);
  assert.equal(result.items[1].pageId, 200);
  assert.equal(result.items[1].kind, "diagram");
  assert.equal(result.items[1].description, "Vector diagram of planets.");
  assert.equal(result.items[1].author, "AstroArt");
  assert.equal(result.items[1].authorUrl, "https://commons.wikimedia.org/wiki/User:AstroArt");
  assert.equal(result.items[1].attributionRequired, true);
  assert.equal(
    result.items[1].viewerUrl,
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Solar_System_Diagram.svg/1280px-Solar_System_Diagram.svg.png"
  );
  assert.ok(result.items[1].attributionText.includes("AstroArt"));
  assert.ok(result.items[1].attributionText.includes("CC BY-SA 4.0"));
  assert.equal(result.pagination.page, 1);
  assert.equal(result.pagination.hasNextPage, true);
  assert.equal(result.pagination.nextOffset, 24);
  assert.equal(result.pagination.totalHits, 320);

  const citation = buildAttributionText(result.items[1]);
  assert.ok(citation.includes("Solar System Diagram"));
});
