import { articleProfileFromNote, parseNote } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_VIEW_SETTINGS,
  baseValue,
  collectBaseFilterOptions,
  collectBasePropertyColumns,
  filterAndSortBaseNotes,
  normalizeBaseViewSettings,
  normalizeSavedBaseViews
} from "./basesModel";

const notes = [
  parseNote({ path: "B.md", content: "---\nstatus: active\nscore: 2\n---\n# Beta\n#project" }),
  parseNote({ path: "A.md", content: "---\nstatus: draft\nscore: 10\n---\n# Alpha\n#study" })
];

describe("bases model", () => {
  it("collects property columns with stable inferred types", () => {
    expect(collectBasePropertyColumns(notes)).toEqual([
      { key: "score", type: "number", count: 2 },
      { key: "status", type: "text", count: 2 }
    ]);
  });

  it("filters across metadata and sorts numeric properties as numbers", () => {
    expect(filterAndSortBaseNotes(notes, {
      ...DEFAULT_BASE_VIEW_SETTINGS,
      query: "project",
      sortKey: "score",
      sortDirection: "desc",
      visibleProperties: []
    }).map((note) => note.path)).toEqual(["B.md"]);
    expect(filterAndSortBaseNotes(notes, {
      ...DEFAULT_BASE_VIEW_SETTINGS,
      query: "",
      sortKey: "score",
      sortDirection: "desc",
      visibleProperties: []
    }).map((note) => note.path)).toEqual(["A.md", "B.md"]);
  });

  it("drops missing columns from persisted settings", () => {
    expect(normalizeBaseViewSettings({
      query: "alpha",
      sortKey: "missing",
      sortDirection: "desc",
      visibleProperties: ["status", "missing"]
    }, ["status"])).toEqual({
      ...DEFAULT_BASE_VIEW_SETTINGS,
      query: "alpha",
      sortKey: "title",
      sortDirection: "desc",
      visibleProperties: ["status"]
    });
  });

  it("folds profile aliases into one canonical column per note, excluding built-ins", () => {
    const legacy = parseNote({
      path: "Legacy.md",
      content: [
        "---", "title: Old", "path: Old", "tags: [History]", "document_type: ''", "kind: Book",
        "domain: Maps", "description: Early maps", "abstract: Other", "url: Library", "authors: [A, B]",
        "创建日期: 2020-01-02", "publication_date: 2000-01-02", "---", "# Legacy"
      ].join("\n")
    });
    const profile = articleProfileFromNote(legacy);
    const columns = collectBasePropertyColumns([legacy]);
    expect(columns.map(({ key }) => key)).toEqual([
      "document_type", "category", "summary", "source", "author", "created", "published"
    ]);
    expect(columns.every(({ count }) => count === 1)).toBe(true);
    expect(columns.map(({ key }) => baseValue(legacy, key))).toEqual([
      profile.documentType, profile.category, profile.summary, profile.source, profile.author,
      profile.created, profile.published
    ]);
  });

  it("combines exact facets, inline tags and search with individual or any missing field", () => {
    const library = [
      parseNote({ path: "A.md", content: "---\ntype: Book\ndomain: Maps\nurl: Archive\n---\n# Atlas\n#History" }),
      parseNote({ path: "B.md", content: "---\ntype: Book\ndomain: Maps\nsummary: Full\nurl: Press\ntags: [history]\n---\n# Beta" }),
      parseNote({ path: "C.md", content: "---\ntype: Booklet\ndomain: Maps\nsummary: Atlas\ntags: [history]\n---\n# Gamma" }),
      parseNote({ path: "D.md", content: "---\ntype: Book\ncategory: Maps\ntags: []\n---\n# Delta" }),
      parseNote({ path: "E.md", content: "---\ntype: Book\ndomain: Maps 2\ntags: [history]\n---\n# Atlas" })
    ];
    const { filters } = DEFAULT_BASE_VIEW_SETTINGS;
    const find = (active: Partial<typeof filters>, query = "") => filterAndSortBaseNotes(library, {
      ...DEFAULT_BASE_VIEW_SETTINGS, query, filters: { ...filters, ...active }
    }).map((note) => note.path).sort();
    expect(collectBaseFilterOptions(library)).toEqual({
      documentType: ["Book", "Booklet"], category: ["Maps", "Maps 2"], tag: ["History"]
    });
    expect(find({ documentType: "Book", category: "Maps", tag: "history", missing: "summary" }, "ATLAS")).toEqual(["A.md"]);
    expect(find({ missing: "any" })).toEqual(["A.md", "C.md", "D.md", "E.md"]);
    expect(find({ missing: "tags" })).toEqual(["D.md"]);
    expect(find({ missing: "source" })).toEqual(["C.md", "D.md", "E.md"]);
    expect(find({ missing: "document_type" })).toEqual([]);
    expect(find({ tag: "hist" })).toEqual([]);
  });

  it("repairs stale filters, duplicate keys and legacy sort choices when restoring settings", () => {
    expect(normalizeBaseViewSettings({
      sortKey: "type",
      visibleProperties: ["tags", "domain", "category", "path", "not-found"],
      filters: { documentType: "Old", tag: "MAP", category: 3, missing: "unknown" }
    }, ["category", "document_type"], { documentType: ["Book"], category: [], tag: ["map"] })).toEqual({
      ...DEFAULT_BASE_VIEW_SETTINGS,
      sortKey: "document_type",
      visibleProperties: ["category"],
      filters: { ...DEFAULT_BASE_VIEW_SETTINGS.filters, tag: "map" }
    });
  });

  it("salvages named settings without note data, invalid entries or duplicate names", () => {
    expect(normalizeSavedBaseViews({})).toEqual([]);
    const settings = {
      ...DEFAULT_BASE_VIEW_SETTINGS,
      query: "map",
      sortKey: "domain",
      visibleProperties: ["domain", "score", "score", "path", 1],
      filters: { tag: "History", missing: "bad", content: "private" },
      notes
    };
    expect(normalizeSavedBaseViews([
      null, 3, { name: 3, settings }, { name: " ", settings }, { name: "Broken", settings: [] },
      { name: "  Maps  ", settings, content: "private" },
      { name: "maps", settings: DEFAULT_BASE_VIEW_SETTINGS },
      { name: "精简", settings: { ...DEFAULT_BASE_VIEW_SETTINGS, visibleProperties: [] } }
    ])).toEqual([
      { name: "Maps", settings: {
        ...DEFAULT_BASE_VIEW_SETTINGS, query: "map", sortKey: "category", visibleProperties: ["category", "score"],
        filters: { ...DEFAULT_BASE_VIEW_SETTINGS.filters, tag: "History" }
      } },
      { name: "精简", settings: { ...DEFAULT_BASE_VIEW_SETTINGS, visibleProperties: [] } }
    ]);
  });
});
