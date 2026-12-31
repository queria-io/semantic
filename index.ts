import { canonicalValue, ontology, type Ontology, type Identifier } from "./ontology.js";
export {
  ontology,
  loadOntology,
  canonicalValue,
  type Ontology,
  type Identifier,
  type Definitions,
} from "./ontology.js";
/** A semantically annotated projection, in the column names seen by viz. */
type Row = Readonly<Record<string, unknown>>;
type Aggregate = "sum" | "average" | "min" | "max" | "none";
type Field = {
  description?: string;
  name: string;
  identifier?: string;
  format?: string;
  type?: string;
  entity?: string;
  form?: string;
  role?: string;
  dimension?: string;
  unit?: unknown;
  aggregate?: Aggregate;
  granularity?: string;
  "fdl:entity"?: string;
  "fdl:form"?: string;
  "fdl:role"?: string;
  "fdl:dimension"?: string;
  "fdl:unit"?: unknown;
  "fdl:aggregate"?: Aggregate;
  "fdl:granularity"?: string;
  semantic?: { role?: string; name?: string; type?: string };
};
export type Resource = {
  name: string;
  columns?: readonly Field[];
  schema?: string | { fields: readonly Field[]; primaryKey?: string | string[] };
  primary_key?: string | string[];
};

export type Column = {
  name: string;
  role?: string;
  entity?: string;
  form?: string;
  unit?: unknown;
  aggregate?: Aggregate;
  granularity?: string;
  identifier?: Identifier;
};
export type Table = { name: string; columns: Column[]; primaryKey: string[]; rows: readonly Row[] };
export type Relation = { from: string; to: string; on: Record<string, string> };
type Review =
  | "context"
  | "missing-key"
  | "ambiguous"
  | "unsupported"
  | "incompatible"
  | "invalid-value"
  | "duplicate-parent"
  | "no-data"
  | "unmatched"
  | "ambiguous-path";
export type Decision =
  | { from: string; to: string; reason: Review; column?: string }
  | { from: string; to: string; relation: Relation };

function unique(names: string[]) {
  if (names.some((n) => !n || n.includes("\0")) || new Set(names).size !== names.length)
    throw Error("Invalid or repeated name");
}
export function readTable(
  resource: Resource,
  rows: readonly Row[],
  options: {
    name?: string;
    ontology?: Ontology;
    identifiers?: Record<string, Identifier>;
  } = {},
): Table {
  const registry = options.ontology ?? ontology;
  const schema = typeof resource.schema === "object" ? resource.schema : undefined;
  const fields = schema?.fields ?? resource.columns;
  if (!fields?.length) throw Error("Missing column definitions");
  const name = options.name ?? resource.name;
  unique([name]);
  unique(fields.map((f) => f.name));
  const key = schema?.primaryKey ?? resource.primary_key ?? [];
  const primaryKey = typeof key === "string" ? [key] : [...key];
  unique(primaryKey);
  for (const k of [...primaryKey, ...Object.keys(options.identifiers ?? {})])
    if (!fields.some((f) => f.name === k)) throw Error("Unknown column " + k);
  const columns = fields.map((f) => {
    const explicit =
      options.identifiers && Object.hasOwn(options.identifiers, f.name)
        ? options.identifiers[f.name]
        : f.identifier
          ? registry.identifier(f.identifier, f.format)
          : undefined;
    if (
      f.identifier &&
      (!explicit ||
        registry.scheme(f.identifier) !== registry.scheme(explicit.scheme) ||
        (f.format && explicit.format !== f.format))
    )
      throw Error("Unknown or conflicting identifier: " + f.identifier);
    const form = f["fdl:form"] ?? f.form;
    const entity = registry.entity(
      f["fdl:entity"] ??
        f.entity ??
        (f.semantic?.role === "entity" ? f.semantic.name : undefined) ??
        explicit?.entity,
    );
    const aggregate = f["fdl:aggregate"] ?? f.aggregate;
    const unit = f["fdl:unit"] ?? f.unit;
    const granularity = f["fdl:granularity"] ?? f.granularity;
    const dim = f["fdl:dimension"] ?? f.dimension ?? f.semantic?.type;
    const role =
      f["fdl:role"] ??
      f.role ??
      (entity
        ? "entity"
        : granularity || dim === "time"
          ? "time"
          : dim === "categorical"
            ? "category"
            : aggregate || unit
              ? "measure"
              : undefined);
    if (
      explicit &&
      (explicit.entity !== entity ||
        form === "name" ||
        role !== "entity" ||
        !explicit.scheme ||
        !explicit.format ||
        explicit.pattern.global ||
        explicit.pattern.sticky)
    )
      throw Error("Invalid identifier override: " + f.name);
    const identifier =
      entity && role === "entity" && form !== "name"
        ? (explicit ?? registry.infer(entity, f.name))
        : undefined;
    const resolved =
      identifier && entity
        ? {
            ...identifier,
            review:
              identifier.review ??
              (typeof f.description === "string" &&
              registry
                .scheme(identifier.scheme)
                ?.reviewTerms?.some((term) => f.description!.includes(term))
                ? "context"
                : undefined),
            requires: [...new Set([...registry.required(entity), ...(identifier.requires ?? [])])],
          }
        : undefined;
    return { name: f.name, entity, role, form, unit, aggregate, granularity, identifier: resolved };
  });
  return { name, columns, rows, primaryKey };
}
export function findSharedEntities(left: Table, right: Table) {
  return [
    ...new Set(
      left.columns.flatMap((c) =>
        c.entity && right.columns.some((r) => r.entity === c.entity) ? [c.entity] : [],
      ),
    ),
  ];
}
export function findRelatedTables(source: Table, tables: Table[]) {
  return tables.filter((t) => t.name !== source.name && findSharedEntities(source, t).length > 0);
}
function valid(v: unknown, id: Identifier): v is string {
  return canonicalValue(v, id) !== undefined;
}
/** All parent key parts must resolve. Never infer uniqueness from a sample. */
export function resolveRelations(
  child: Table,
  parent: Table,
  bindings?: Record<string, string>,
): Decision {
  const from = child.name,
    to = parent.name;
  const review = (reason: Review, column?: string): Decision => ({ from, to, reason, column });
  if (from === to || !parent.primaryKey.length) return review("missing-key");
  if (
    bindings &&
    (Object.keys(bindings).length !== parent.primaryKey.length ||
      new Set(Object.values(bindings)).size !== parent.primaryKey.length)
  )
    return review("missing-key");
  const parts: [Column, Column][] = [];
  const subjects = parent.primaryKey.map((k) => parent.columns.find((c) => c.name === k)?.entity);

  for (const key of parent.primaryKey) {
    const target = parent.columns.find((c) => c.name === key)!;
    const id = target.identifier;
    if (!id) return review("unsupported", key);
    if (id.requires?.some((e) => !subjects.includes(e))) return review("missing-key", key);
    if (id.review) return review("context", key);
    let matches = child.columns.filter((c) =>
      bindings
        ? Object.hasOwn(bindings, c.name) && bindings[c.name] === key
        : c.entity === target.entity && c.form !== "name",
    );
    if (
      !bindings &&
      matches.length === 2 &&
      child.rows.length &&
      id.aliasesByValue?.some((pair) => matches.every((m) => pair.includes(m.name)))
    ) {
      const [a, b] = matches;
      if (
        a.identifier &&
        b.identifier &&
        !a.identifier.review &&
        !b.identifier.review &&
        a.identifier.scheme === id.scheme &&
        b.identifier.scheme === id.scheme &&
        child.rows.every((row) => {
          const x = canonicalValue(row[a.name], a.identifier!);
          return x !== undefined && x === canonicalValue(row[b.name], b.identifier!);
        })
      )
        matches = matches.filter((c) => c.identifier?.format === id.format);
    }
    if (matches.length !== 1) return review(matches.length ? "ambiguous" : "missing-key", key);
    const src = matches[0],
      other = src.identifier;
    if (!other) return review("unsupported", src.name);
    if (other.review) return review("context", src.name);
    if (other.scheme !== id.scheme || other.format !== id.format || other.entity !== id.entity)
      return review("incompatible", src.name);
    if (parts.some(([c]) => c.name === src.name)) return review("ambiguous", key);
    parts.push([src, target]);
  }
  if (!child.rows.length || !parent.rows.length) return review("no-data");
  const keys = new Set<string>();
  for (const [i, rows] of [
    [1, parent.rows],
    [0, child.rows],
  ] as const) {
    for (const row of rows) {
      const tuple = [];
      for (const pair of parts) {
        const c = pair[i],
          value = row[c.name];
        if (!valid(value, c.identifier!)) return review("invalid-value", c.name);
        tuple.push(value);
      }
      const k = JSON.stringify(tuple);
      if (i === 1) {
        if (keys.has(k)) return review("duplicate-parent");
        keys.add(k);
      } else if (!keys.has(k)) return review("unmatched");
    }
  }
  return {
    from,
    to,
    relation: { from, to, on: Object.fromEntries(parts.map(([c, t]) => [c.name, t.name])) },
  };
}
/** The caller picks dimension tables. Avoid an arbitrary choice between two paths. */
export function compileRelations(tables: Table[], parents: Table[]) {
  unique([...tables, ...parents].map((t) => t.name));
  const relations: Relation[] = [],
    reviews: Decision[] = [];
  for (const table of tables) {
    const decisions = findRelatedTables(table, parents).map((p) => resolveRelations(table, p));
    for (const d of decisions) {
      if ("reason" in d) {
        reviews.push(d);
        continue;
      }
      const keys = Object.keys(d.relation.on);
      if (
        decisions.some(
          (o) => o !== d && "relation" in o && keys.some((k) => Object.hasOwn(o.relation.on, k)),
        )
      )
        reviews.push({ from: d.from, to: d.to, reason: "ambiguous-path" });
      else relations.push(d.relation);
    }
  }
  return { relations, reviews };
}
// A parent created from the same rows as the SQL projection.
export function dimension(table: Table, name: string, keys: string[]) {
  unique([name]);
  unique(keys);
  if (!keys.length || table.name === name) throw Error("Invalid dimension");
  const columns = keys.map((k) => {
    const c = table.columns.find((c) => c.name === k);
    if (!c?.identifier) throw Error("Unsupported key " + k);
    return c;
  });
  const distinct = new Map<string, Row>();
  for (const row of table.rows) {
    const tuple = columns.map((c) => {
      const v = row[c.name];
      if (!valid(v, c.identifier!)) throw Error("Invalid value for " + c.name);
      return v;
    });
    distinct.set(JSON.stringify(tuple), Object.fromEntries(keys.map((k, i) => [k, tuple[i]])));
  }
  return {
    table: { name, columns, primaryKey: [...keys], rows: [...distinct.values()] },
    query: "SELECT DISTINCT " + keys.map(quote).join(", ") + " FROM " + quote(table.name),
  };
}
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
/** Single table only. No free-form SQL or cross-period aggregation. */
export function resolveMetrics(table: Table, measure: string, groupBy: string[]) {
  unique([...groupBy, measure]);
  const m = table.columns.find((c) => c.name === measure);
  const op = m?.aggregate;
  if (m?.role !== "measure" || !op || !["sum", "average", "min", "max"].includes(op))
    throw Error("Undeclared or unsupported aggregation");
  for (const key of groupBy)
    if (
      !table.columns.some(
        (c) => c.name === key && ["time", "entity", "category"].includes(c.role ?? ""),
      )
    )
      throw Error("Unknown dimension " + key);
  if (table.columns.some((c) => c.role === "time" && !groupBy.includes(c.name)))
    throw Error("Time dimension required");
  return { column: measure, operation: op === "average" ? "avg" : op, unit: m.unit };
}
export function compileSQL(table: Table, measure: string, groupBy: string[] = []) {
  const m = resolveMetrics(table, measure, groupBy);
  const keys = groupBy.map(quote);
  return (
    "SELECT " +
    [...keys, m.operation + "(" + quote(measure) + ") AS " + quote(measure)].join(", ") +
    " FROM " +
    quote(table.name) +
    (keys.length ? " GROUP BY " + keys.join(", ") : "")
  );
}
