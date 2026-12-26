import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("volume list shows all mounts and distinguishes unavailable values", async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { VolumeList } = await server.ssrLoadModule("/src/components/VolumeStorage.tsx");
    const render = (props) => renderToStaticMarkup(React.createElement(VolumeList, { mac: true, ...props }));
    const volumes = [
      { mountPath: "/", displayName: "Startup", isStartup: true, totalBytes: 1000, freeBytes: 300, availableBytes: 0, importantUsageAvailableBytes: 500, purgeableBytes: null, snapshotCount: 3, purgeableSnapshotCount: 0 },
      { mountPath: "/Volumes/Backup", displayName: "Backup", isStartup: false, totalBytes: null, freeBytes: null, availableBytes: null, purgeableBytes: null, snapshotCount: null, purgeableSnapshotCount: null },
    ];
    const html = render({ supported: true, error: false, summary: { supported: true, volumes } });
    assert.match(html, /Startup/);
    assert.match(html, /\/Volumes\/Backup/);
    assert.match(html, /0 B/);
    assert.match(html, /Unavailable/);
    assert.match(html, /not additive/);
    assert.match(html, /Snapshots<\/b>.*?3 local/);
    assert.match(html, /0 purgeable/);
    assert.match(html, /Purgeable<\/b><\/span><span class="plan-count">Unavailable/);
    assert.match(html, /500 B for important use/);
    // Windows never reports purgeable space or snapshots: no rows for them, instead of "Unavailable".
    const drive = { ...volumes[1], mountPath: "D:\\", displayName: "Data", totalBytes: 1000, availableBytes: 400 };
    assert.doesNotMatch(render({ mac: false, supported: true, error: false, summary: { supported: true, volumes: [drive] } }), /Purgeable|Snapshots|macOS|Unavailable/);
    assert.match(render({ supported: true, error: false, summary: { supported: false, volumes: [] } }), /not supported/);
    assert.match(render({ supported: false, error: false, summary: null }), /newer backend/);
    assert.match(render({ supported: true, error: true, summary: null }), /Couldn’t load/);
  } finally {
    await server.close();
  }
});

test("known-space rows distinguish partial, unavailable and measurement-only locations", async () => {
  globalThis.window = { location: { search: "" }, __TAURI_INTERNALS__: {} };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { InsightRows } = await server.ssrLoadModule("/src/components/SpaceInsights.tsx");
    const summary = {
      supported: true, measuredAt: "2026-12-16T00:00:00Z", measuredBytes: 100, complete: false,
      items: [
        { id: "user-caches", label: "Cache", location: "~/.cache", status: "partial", bytes: 100, fileCount: 2, sizeBasis: "allocated" },
        { id: "ios-backups", label: "Backups", location: "~/Backups", status: "unavailable", fileCount: 0, sizeBasis: "allocated" },
      ],
    };
    const html = renderToStaticMarkup(React.createElement(InsightRows, { summary, os: "linux", canPreview: true, busy: false, onPreview() {} }));
    assert.match(html, /At least 100 B/);
    assert.match(html, /Unavailable/);
    assert.match(html, /Preview…/);
    assert.match(html, /Measurement only/);
    assert.match(html, /not guaranteed reclaimed space/);
    assert.match(html, /Some locations are incomplete or unavailable/);
  } finally {
    await server.close();
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
