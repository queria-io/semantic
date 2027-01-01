import test from "node:test";
import assert from "node:assert/strict";
import {
  planRelation,
  ontology,
  loadOntology,
  readTable,
  findSharedEntities,
  findRelatedTables,
  resolveRelations,
  compileRelations,
  dimension,
  compileSQL,
  resolveMetrics,
} from "@queria-io/semantic";

const pref = readTable(
  {
    name: "feeds",
    schema: {
      fields: [{ name: "prefecture_code", "fdl:role": "entity", "fdl:entity": "jp.prefecture" }],
    },
  },
  [{ prefecture_code: "13" }, { prefecture_code: "13" }],
);
const areas = readTable({ name: "areas", columns: [{ name: "pref_code", entity: "prefecture" }] }, [
  { pref_code: "13" },
  { pref_code: "27" },
  { pref_code: "13" },
]);
const { table: parent, query } = dimension(areas, "regions", ["pref_code"]);
test("FDL and legacy fields, distinct dimension, different column names", () => {
  assert.deepEqual(findSharedEntities(pref, areas), ["jp.prefecture"]);
  assert.equal(findRelatedTables(pref, [areas, pref]).length, 1);
  assert.equal(parent.rows.length, 2);
  assert.equal(query, 'SELECT DISTINCT "pref_code" FROM "areas"');
  assert.deepEqual(compileRelations([pref], [parent]), {
    relations: [{ from: "feeds", to: "regions", on: { prefecture_code: "pref_code" } }],
    reviews: [],
  });
});
test("data validation and missing keys", () => {
  assert.equal(resolveRelations(pref, areas).reason, "missing-key");
  assert.equal(
    resolveRelations(pref, { ...areas, primaryKey: ["pref_code"] }).reason,
    "duplicate-parent",
  );
  for (const [code, reason] of [
    ["47", "unmatched"],
    ["00", "invalid-value"],
    [13, "invalid-value"],
    [null, "invalid-value"],
  ])
    assert.equal(
      resolveRelations({ ...pref, rows: [{ prefecture_code: code }] }, parent).reason,
      reason,
    );
  assert.equal(resolveRelations({ ...pref, rows: [] }, parent).reason, "no-data");
  assert.throws(() => dimension(pref, "d", ["unknown"]));
});
test("name is never an identifier, even on a code-shaped column", () => {
  const t = readTable(
    { name: "t", columns: [{ name: "pref_code", entity: "jp.prefecture", form: "name" }] },
    [{ pref_code: "13" }],
  );
  assert.equal(resolveRelations(t, parent).reason, "missing-key");
});
test("conflicting parents fail closed", () => {
  const plan = compileRelations([pref], [parent, { ...parent, name: "other" }]);
  assert.equal(plan.relations.length, 0);
  assert.deepEqual(
    plan.reviews.map((r) => r.reason),
    ["ambiguous-path", "ambiguous-path"],
  );
});
test("two corporations in a row need an explicit choice", () => {
  const id = "jp.legal_entity_number";
  const cols = ["original", "successor"].map((name) => ({ name, identifier: id }));
  const value = "1180301018771";
  const t = readTable({ name: "history", columns: cols }, [
    { original: value, successor: "2000000000000" },
  ]);
  const p = readTable(
    { name: "companies", schema: { fields: [{ name: "id", identifier: id }], primaryKey: "id" } },
    [{ id: value }],
  );
  assert.equal(resolveRelations(t, p).reason, "ambiguous");
  assert.equal(resolveRelations(t, p, { successor: "id" }).reason, "unmatched");
  assert.deepEqual(resolveRelations(t, p, { original: "id" }).relation.on, { original: "id" });
  assert.throws(() =>
    readTable({ name: "t", columns: [{ name: "x", identifier: "unknown" }] }, []),
  );
});
test("5 and 6 digit code forms require normalization before filtering", () => {
  const t = readTable({ name: "a", columns: [{ name: "city_code", entity: "city" }] }, [
    { city_code: "13101" },
  ]);
  const p = readTable(
    { name: "b", columns: [{ name: "lg_code", entity: "city" }], primary_key: "lg_code" },
    [{ lg_code: "131016" }],
  );
  assert.equal(resolveRelations(t, p).reason, "incompatible");
  assert.throws(() => dimension({ ...p, rows: [{ lg_code: "131017" }] }, "check", ["lg_code"]));
});
test("town requires municipality and town ID together", () => {
  const opts = {
    identifiers: {
      town_id: { scheme: "example.town", entity: "jp.town", format: "seven", pattern: /^\d{7}$/ },
    },
  };
  const table = readTable(
    { name: "source", columns: [{ name: "city_code", entity: "city" }, { name: "town_id" }] },
    [
      { city_code: "13101", town_id: "0000001" },
      { city_code: "13102", town_id: "0000001" },
    ],
    opts,
  );
  assert.equal(
    resolveRelations(table, dimension(table, "towns", ["town_id"]).table).reason,
    "missing-key",
  );
  const p = dimension(table, "towns", ["city_code", "town_id"]).table;
  assert.deepEqual(resolveRelations(table, p).relation.on, {
    city_code: "city_code",
    town_id: "town_id",
  });
});
test("declared aggregation, quote identifiers, forbid summing across time", () => {
  const t = readTable(
    {
      name: 'a"b',
      schema: {
        fields: [
          { name: "year", "fdl:role": "time", "fdl:granularity": "year" },
          { name: "people", "fdl:role": "measure", "fdl:unit": "人", "fdl:aggregate": "sum" },
          { name: "rate", role: "measure", aggregate: "none" },
        ],
      },
    },
    [],
  );
  assert.equal(t.columns[0].granularity, "year");
  assert.equal(resolveMetrics(t, "people", ["year"]).unit, "人");
  assert.equal(
    compileSQL(t, "people", ["year"]),
    'SELECT "year", sum("people") AS "people" FROM "a""b" GROUP BY "year"',
  );
  assert.throws(() => compileSQL(t, "people"));
  assert.throws(() => compileSQL(t, "rate", ["year"]));
  assert.throws(() => compileSQL(t, "people", ["bogus"]));
});

test("code conversions preserve zeros and reject invalid or unrelated codes", () => {
  const code = (v, a, b) => ontology.convert(v, "jp.local_government_code", a, b);
  assert.equal(code("13", "pref2", "pref6"), "130001");
  assert.equal(code("13101", "city5", "city6"), "131016");
  assert.equal(code(code("01101", "city5", "city6"), "city6", "city5"), "01101");
  assert.throws(() => code("131019", "city6", "city5"));
  assert.throws(() => code("13000", "city5", "city6"));
  assert.throws(() => code("13", "pref2", "city5"));
  assert.throws(() => ontology.convert("JPN", "iso_3166_1", "alpha3", "alpha2"), /lookup/);
});
test("external definitions drive inference and check digit conversion", () => {
  const data = {
    version: 1,
    entities: { item: { aliases: ["old"], pattern: "[0-9]+", kind: "object" } },
    schemes: {
      code: {
        aliases: ["legacy"],
        entities: ["item"],
        pattern: "[0-9]+",
        entityId: true,
        check: { weights: [2], modulus: 11, digits_modulus: 10 },
        formats: {
          short: { entity: "item", pattern: "[0-9]", columns: ["id"], pad: "" },
          full: { entity: "item", pattern: "[0-9]{2}", columns: [], checked: true },
        },
      },
    },
  };
  const custom = loadOntology(data);
  assert.equal(custom.convert("2", "legacy", "short", "full"), "27");
  assert.equal(
    readTable({ name: "t", columns: [{ entity: "old", name: "id" }] }, [], { ontology: custom })
      .columns[0].identifier.scheme,
    "code",
  );
  data.schemes.code.formats.full.columns.push("id");
  assert.throws(() => loadOntology(data), /Duplicate/);
});
test("paired codes must agree on every row, and context may veto a match", () => {
  const parent = readTable(
    { name: "p", primary_key: "lg_code", columns: [{ name: "lg_code", entity: "city" }] },
    [{ lg_code: "131016" }],
  );
  const child = (code, description) =>
    readTable(
      {
        name: "c",
        columns: [
          { name: "city_code", entity: "city", description },
          { name: "local_government_code", entity: "jp.city" },
        ],
      },
      [{ city_code: "13101", local_government_code: code }],
    );
  assert.deepEqual(resolveRelations(child("131016"), parent).relation.on, {
    local_government_code: "lg_code",
  });
  assert.equal(resolveRelations(child("131024"), parent).reason, "ambiguous");
  assert.equal(resolveRelations(child("131016", "独自コード"), parent).reason, "ambiguous");
  assert.equal(ontology.scheme("jp.postal_code").entityId, false);
});

test("plan emits a derived key for validated representations only", () => {
  const parent = readTable(
    { name: "p", primary_key: "lg_code", columns: [{ name: "lg_code", entity: "city" }] },
    [{ lg_code: "131016" }],
  );
  const child = readTable({ name: 'f"acts', columns: [{ name: "city_code", entity: "jp.city" }] }, [
    { city_code: "13101" },
  ]);
  const plan = planRelation(child, parent, "converted");
  assert.deepEqual(plan.relation, { from: "converted", to: "p", on: { __semantic_0: "lg_code" } });
  assert.match(plan.projection.query, /IN \('13101'\)/);
  assert.match(plan.projection.query, /FROM "f""acts"/);
  assert.equal(
    planRelation({ ...child, rows: [{ city_code: "13102" }] }, parent, "view").reason,
    "unmatched",
  );
  assert.equal(
    planRelation({ ...child, rows: [{ city_code: "13100x" }] }, parent, "view").reason,
    "invalid-value",
  );
  assert.equal(planRelation({ ...child, rows: [] }, parent, "view").projection, undefined);
});
test("link roles disambiguate origin and destination", () => {
  const parent = readTable(
    {
      name: "dest",
      primary_key: "pref_code",
      columns: [{ name: "pref_code", entity: "prefecture", linkRole: "destination" }],
    },
    [{ pref_code: "13" }],
  );
  const child = readTable(
    {
      name: "trip",
      columns: ["origin", "destination"].map((linkRole) => ({
        name: linkRole + "_prefecture_code",
        entity: "prefecture",
        linkRole,
      })),
    },
    [{ origin_prefecture_code: "27", destination_prefecture_code: "13" }],
  );
  assert.deepEqual(resolveRelations(child, parent).relation.on, {
    destination_prefecture_code: "pref_code",
  });
  assert.equal(
    resolveRelations(child, parent, { origin_prefecture_code: "pref_code" }).reason,
    "role",
  );
});
test("versioned code lists validate membership and map stable IDs", () => {
  const options = {
    codeLists: ["alpha2", "alpha3"].map((format, i) => ({
      format,
      scheme: "iso_3166_1",
      version: "2026",
      entries: new Map([[i ? "JPN" : "JP", "japan"]]),
    })),
  };
  const country = (name, k, v) =>
    readTable(
      { name, primary_key: k, columns: [{ entity: "country", name: k, codeVersion: "2026" }] },
      [{ [k]: v }],
      options,
    );
  const jp = country("p", "iso2_code", "JP");
  assert.match(
    planRelation(country("f", "iso3_code", "JPN"), jp, "x").projection.query,
    /THEN 'JP'/,
  );
  assert.equal(resolveRelations(country("f", "iso2_code", "XX"), jp).reason, "unlisted");
  const missing = readTable(
    { name: "f", columns: [{ entity: "country", name: "iso2_code", codeVersion: "2026" }] },
    [{ iso2_code: "JP" }],
  );
  assert.equal(resolveRelations(missing, jp).reason, "context");
});
test("statistical area editions must match", () => {
  const area = (name, codeVersion) =>
    readTable(
      {
        name,
        primary_key: "key_code",
        columns: [{ name: "key_code", entity: "jp.small_area", codeVersion }],
      },
      [{ key_code: "13101001001" }],
    );
  assert.equal(resolveRelations(area("x", "2015"), area("y", "2020")).reason, "version");
  assert.ok(resolveRelations(area("x", "2020"), area("y", "2020")).relation);
  assert.equal(resolveRelations(area("x"), area("y")).reason, "context");
});
test("scope must be present in the key after SQL normalization", () => {
  const town = { name: "street_address_id", entity: "jp.town" };
  const child = readTable(
    {
      name: "a",
      columns: [
        { name: "city_code", entity: "city" },
        { ...town, scope: ["city_code"] },
      ],
    },
    [{ city_code: "13101", street_address_id: "0000001" }],
  );
  const parent = readTable(
    {
      name: "b",
      columns: [
        { name: "lg_code", entity: "city" },
        { ...town, scope: ["lg_code"] },
      ],
      primary_key: ["lg_code", "street_address_id"],
    },
    [{ lg_code: "131016", street_address_id: "0000001" }],
  );
  assert.equal(
    resolveRelations(child, { ...parent, primaryKey: ["street_address_id"] }).reason,
    "missing-key",
  );
  assert.deepEqual(planRelation(child, parent, "normalized").relation.on, {
    __semantic_0: "lg_code",
    street_address_id: "street_address_id",
  });
});
test("ambiguous conversion lists and unverified five-digit aliases stay unlinked", () => {
  const options = {
    codeLists: [
      {
        format: "alpha3",
        scheme: "iso_3166_1",
        version: "v1",
        entries: new Map([["JPN", "japan"]]),
      },
      {
        format: "alpha2",
        scheme: "iso_3166_1",
        version: "v1",
        entries: new Map([
          ["JP", "japan"],
          ["XX", "japan"],
        ]),
      },
    ],
  };
  const make = (name, k, v) =>
    readTable(
      { name, primary_key: k, columns: [{ name: k, entity: "country", codeVersion: "v1" }] },
      [{ [k]: v }],
      options,
    );
  assert.equal(
    planRelation(make("a", "iso3_code", "JPN"), make("b", "iso2_code", "JP"), "keyed").reason,
    "incompatible",
  );
  assert.throws(() => dimension(make("a", "iso2_code", "ZZ"), "d", ["iso2_code"]));
  const parent = readTable(
    { name: "cities", primary_key: "lg_code", columns: [{ name: "lg_code", entity: "city" }] },
    [{ lg_code: "131016" }],
  );
  const child = readTable(
    {
      name: "facts",
      columns: ["city_code", "local_government_code"].map((name) => ({ name, entity: "jp.city" })),
    },
    [{ city_code: "13101", local_government_code: "13101" }],
  );
  assert.equal(planRelation(child, parent, "projection").reason, "ambiguous");
});

test("rdfType selects a class, then formats and values determine the join", () => {
  const rdfType = "https://queria.io/ns#jp.city";
  const city = (field, code) =>
    readTable(
      { name: "area", schema: { fields: [{ name: "local_government_code", ...field }], primaryKey: "local_government_code" } },
      [{ local_government_code: code }],
    );
  const areas = city({ rdfType }, "131016");
  assert.deepEqual(areas, city({ "fdl:entity": "jp.city" }, "131016"));
  const facts = readTable(
    { name: "facts", columns: [{ name: "city_code", rdfType }] },
    [{ city_code: "13101" }],
  );
  const plan = planRelation(facts, areas, "converted");
  assert.deepEqual(plan.relation.on, { __semantic_0: "local_government_code" });
  assert.equal(planRelation(facts, city({ rdfType }, "131019"), "v").reason, "invalid-value");
  assert.equal(city({ rdfType, "queria:form": "name" }, "131016").columns[0].identifier, undefined);
  assert.throws(() => city({ rdfType, entity: "jp.prefecture" }, "131016"), /Conflicting/);
  assert.throws(() => city({ rdfType, "queria:form": "name", form: "code" }, "131016"), /Conflicting/);
  assert.deepEqual(city({ rdfType, entity: "city" }, "131016"), areas);
  for (const type of ["https://example.org/#jp.city", "https://schema.org/City", "jp.city"]) {
    assert.equal(city({ rdfType: type }, "131016").columns[0].identifier, undefined);
  }
});

test("class URIs have one owner in the selected ontology", () => {
  const uri = "https://schema.org/Country";
  assert.equal(ontology.entityForClass(uri), "country");
  const field = readTable({ name: "t", columns: [{ name: "iso2_code", rdfType: uri }] }, []);
  assert.equal(field.columns[0].entity, "country");
  const e = { aliases: [], pattern: ".+", kind: "test", rdfTypes: ["urn:test:code"] };
  const custom = loadOntology({ version: 1, entities: { item: e }, schemes: {} });
  assert.equal(custom.entityForClass(uri), undefined);
  assert.equal(custom.entityForClass("urn:test:code"), "item");
  assert.throws(() => loadOntology({ version: 1, entities: { a: e, b: e }, schemes: {} }), /Duplicate/);
});
