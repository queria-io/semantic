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
  rdfType?: string;
  "queria:form"?: string;
  entity?: string;
  scope?: readonly string[];
  linkRole?: string;
  codeVersion?: string;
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
  scope?: readonly string[];
  linkRole?: string;
  codeVersion?: string;
  form?: string;
  unit?: unknown;
  aggregate?: Aggregate;
  granularity?: string;
  codes?: ReadonlyMap<string, string>;
  identifier?: Identifier;
};
export type Table = { name: string; columns: Column[]; primaryKey: string[]; rows: readonly Row[] };
export type Relation = { from: string; to: string; on: Record<string, string> };
type Review =
  | "version"
  | "role"
  | "unlisted"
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
/** Each entry maps a representation to the stable ID shared by that edition. */
export type CodeList = {
  scheme: string;
  format: string;
  version: string;
  entries: ReadonlyMap<string, string>;
};
export function readTable(
  resource: Resource,
  rows: readonly Row[],
  options: {
    name?: string;
    ontology?: Ontology;
    codeLists?: readonly CodeList[];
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
    const forms = [f["queria:form"], f["fdl:form"], f.form].filter((x) => x !== undefined);
    if (new Set(forms).size > 1) throw Error("Conflicting forms: " + f.name);
    const form = forms[0];
    const declared = [
      f["fdl:entity"],
      f.entity,
      f.semantic?.role === "entity" ? f.semantic.name : undefined,
      explicit?.entity,
    ].map((e) => registry.entity(e)).filter((e) => e !== undefined);
    // A class can describe a column without defining a join key. Never fetch
    // it or infer an identifier by truncating its URI.
    const entity = f.rdfType === undefined ? declared[0] : registry.entityForClass(f.rdfType);
    if (declared.some((e) => e !== entity)) throw Error("Conflicting entity: " + f.name);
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
              typeof f.description === "string" &&
              registry
                .scheme(identifier.scheme)
                ?.reviewTerms?.some((term) => f.description!.includes(term))
                ? "context"
                : identifier.review,
            requires: [...new Set([...registry.required(entity), ...(identifier.requires ?? [])])],
          }
        : undefined;
    const lists =
      options.codeLists?.filter(
        (l) => l.scheme === resolved?.scheme && l.format === resolved?.format,
      ) ?? [];
    const selected = lists.filter((l) => l.version === f.codeVersion);
    if (lists.length && (!f.codeVersion?.trim() || selected.length !== 1))
      throw Error("Missing or ambiguous code list: " + f.name);
    const codes = selected[0] && new Map(selected[0].entries);
    if (codes && resolved) {
      for (const [code, id] of codes)
        if (!valid(code, resolved) || !id) throw Error("Invalid code list: " + f.name);
      if (resolved.review === "membership") resolved.review = undefined;
    }
    if (
      resolved &&
      f.codeVersion?.trim() &&
      (resolved.review === "vintage" || resolved.review === "year")
    )
      resolved.review = undefined;
    return {
      name: f.name,
      entity,
      role,
      form,
      unit,
      aggregate,
      granularity,
      identifier: resolved,
      scope: f.scope,
      linkRole: f.linkRole,
      codeVersion: f.codeVersion,
      codes,
    };
  });
  for (const c of columns)
    if (c.scope) {
      unique([c.name, ...c.scope]);
      if (c.scope.some((k) => !columns.some((x) => x.name === k && x.identifier)))
        throw Error("Invalid scope: " + c.name);
    }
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
        : c.entity === target.entity &&
          c.form !== "name" &&
          (!target.linkRole || c.linkRole === target.linkRole),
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
        !a.linkRole &&
        !b.linkRole &&
        a.codeVersion === b.codeVersion &&
        !a.identifier.review &&
        !b.identifier.review &&
        a.identifier.scheme === id.scheme &&
        b.identifier.scheme === id.scheme &&
        child.rows.every((row) => {
          const left = row[a.name],
            right = row[b.name];
          if (typeof left !== "string" || typeof right !== "string") return false;
          if ((a.codes && !a.codes.has(left)) || (b.codes && !b.codes.has(right))) return false;
          if (a.codes && b.codes && a.codes.get(left) !== b.codes.get(right)) return false;
          const x = canonicalValue(left, a.identifier!);
          return x !== undefined && x === canonicalValue(row[b.name], b.identifier!);
        })
      )
        matches = matches.filter((c) => c.identifier?.format === id.format);
    }
    if (matches.length !== 1) return review(matches.length ? "ambiguous" : "missing-key", key);
    const src = matches[0],
      other = src.identifier;
    if (src.linkRole && target.linkRole !== src.linkRole && !(bindings && !target.linkRole))
      return review("role", src.name);
    if (target.linkRole && src.linkRole !== target.linkRole) return review("role", src.name);
    if (src.codeVersion !== target.codeVersion) return review("version", src.name);
    if (!other) return review("unsupported", src.name);
    if (other.review) return review("context", src.name);
    if (other.scheme !== id.scheme || other.format !== id.format || other.entity !== id.entity)
      return review("incompatible", src.name);
    if (parts.some(([c]) => c.name === src.name)) return review("ambiguous", key);
    parts.push([src, target]);
  }
  for (const [source, target] of parts) {
    const required = source.identifier?.requires ?? [];
    if (required.some((e) => !subjects.includes(e))) return review("missing-key", source.name);
    if (
      source.scope?.some((k) => !parts.some(([s]) => s.name === k)) ||
      target.scope?.some((k) => !parent.primaryKey.includes(k))
    )
      return review("missing-key", source.name);
    if (
      source.scope &&
      target.scope &&
      (source.scope.length !== target.scope.length ||
        source.scope.some(
          (k) => !parts.some(([s, t]) => s.name === k && target.scope!.includes(t.name)),
        ))
    )
      return review("incompatible", source.name);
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
        if (c.codes && !c.codes.has(value)) return review("unlisted", c.name);
        if (
          i === 0 &&
          pair[0].codes &&
          pair[1].codes &&
          pair[0].codes.get(value) !== pair[1].codes.get(value)
        )
          return review("incompatible", c.name);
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
      if (!valid(v, c.identifier!) || (c.codes && !c.codes.has(v)))
        throw Error("Invalid value for " + c.name);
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

/** Materialize a view before registering the relation. Never change the original key. */
export function planRelation(
  child: Table,
  parent: Table,
  view: string,
  bindings?: Record<string, string>,
) {
  unique([child.name, parent.name, view]);
  const direct = resolveRelations(child, parent, bindings);
  if (!("reason" in direct) || direct.reason !== "incompatible") return direct;
  const columns = [...child.columns],
    rows = child.rows.map((row) => ({ ...row }));
  const expressions: string[] = [];
  const on: Record<string, string> = Object.create(null);
  const renamed = new Map<string, string>();
  for (const key of parent.primaryKey) {
    const target = parent.columns.find((c) => c.name === key)!;
    const dest = target.identifier;
    const candidates = child.columns.filter((c) =>
      bindings
        ? Object.hasOwn(bindings, c.name) && bindings[c.name] === key
        : c.entity === target.entity &&
          c.form !== "name" &&
          (!target.linkRole || target.linkRole === c.linkRole),
    );
    if (!dest || candidates.length !== 1) return direct;
    const c = candidates[0],
      src = c.identifier;
    if (
      !src ||
      src.scheme !== dest.scheme ||
      src.entity !== dest.entity ||
      src.review ||
      dest.review ||
      src.requires?.some(
        (e) =>
          !parent.primaryKey.some((k) =>
            parent.columns.some((col) => col.name === k && col.entity === e),
          ),
      )
    )
      return direct;
    if (c.codeVersion !== target.codeVersion)
      return { from: child.name, to: parent.name, reason: "version" as const };
    if (c.linkRole !== target.linkRole && (!bindings || target.linkRole)) return direct;
    if (src.format === dest.format) {
      on[c.name] = key;
      continue;
    }
    const alias = "__semantic_" + expressions.length;
    if (columns.some((x) => x.name.toLowerCase() === alias))
      throw Error("Projection name collision");
    const index = new Map<string, string>();
    if (c.codes && target.codes) {
      if (new Set(c.codes.values()).size !== c.codes.size) return direct;
      for (const [code, id] of target.codes) {
        if (index.has(id)) return direct;
        index.set(id, code);
      }
    } else if (!src.check || JSON.stringify(src.check) !== JSON.stringify(dest.check))
      return direct;
    const pairs = new Map<string, string>();
    for (const row of rows) {
      const value = row[c.name];
      if (!valid(value, src))
        return { from: child.name, to: parent.name, reason: "invalid-value" as const };
      if (c.codes && !c.codes.has(value))
        return { from: child.name, to: parent.name, reason: "unlisted" as const };
      const normalized = canonicalValue(value, src)!;
      const code =
        c.codes && target.codes
          ? index.get(c.codes.get(value)!)
          : dest.checked
            ? normalized
            : normalized.slice(0, -1 - (dest.pad?.length ?? 0));
      if (
        !code ||
        !valid(code, dest) ||
        (!(c.codes && target.codes) && canonicalValue(code, dest) !== normalized)
      )
        return direct;
      if (!/^[A-Za-z0-9]+$/.test(value) || !/^[A-Za-z0-9]+$/.test(code)) return direct;
      pairs.set(value, code);
      row[alias] = code;
    }
    if (!pairs.size) return direct;
    // A closed mapping keeps unobserved codes NULL, including newly added rows.
    const col = quote(c.name);
    if (src.check && !(c.codes && target.codes)) {
      const { weights, modulus, digits_modulus } = src.check;
      // Custom identifiers may come from the caller, so validate every SQL token.
      if (
        !weights.length ||
        ![...weights, modulus, digits_modulus].every(
          (n) => Number.isSafeInteger(n) && n > 0 && n < 1000,
        ) ||
        !/^0*$/.test(src.pad ?? "")
      )
        return direct;
      const body = src.checked
        ? `substr(${col},1,${weights.length})`
        : src.pad
          ? `(${col} || '${src.pad}')`
          : col;
      const sum = weights
        .map((w, i) => `${w} * cast(substr(${body},${i + 1},1) as integer)`)
        .join(" + ");
      const digit = `cast((${modulus} - ((${sum}) % ${modulus})) % ${digits_modulus} as varchar)`;
      const expr = dest.checked
        ? `(${body} || ${digit})`
        : `substr(${body},1,${weights.length - (dest.pad?.length ?? 0)})`;
      const allowed = Array.from(pairs.keys(), (v) => "'" + v + "'").join(",");
      expressions.push(
        `CASE WHEN ${col} IN (${allowed}) THEN ${expr} ELSE NULL END AS ${quote(alias)}`,
      );
    } else {
      const arms = Array.from(pairs, ([a, b]) => "WHEN " + col + " = '" + a + "' THEN '" + b + "'");
      expressions.push("CASE " + arms.join(" ") + " ELSE NULL END AS " + quote(alias));
    }
    renamed.set(c.name, alias);
    columns.push({ ...target, name: alias, scope: c.scope });
    on[alias] = key;
  }
  if (!expressions.length) return direct;
  const projected = {
    ...child,
    name: view,
    columns: columns.map((c) => ({ ...c, scope: c.scope?.map((k) => renamed.get(k) ?? k) })),
    rows,
  };
  const decision = resolveRelations(projected, parent, on);
  if ("reason" in decision) return { ...decision, from: child.name };
  return {
    ...decision,
    projection: {
      name: view,
      query: "SELECT *, " + expressions.join(", ") + " FROM " + quote(child.name),
    },
  };
}
